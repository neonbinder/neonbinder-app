import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { Input } from "@/components/primitives";
import { focusWithoutOpening } from "@/components/primitives/Autocomplete";
import NeonButton from "@/components/modules/NeonButton";
import { PlayerAutocomplete } from "@/components/PlayerAutocomplete";
import { userFacingMessage } from "@/lib/errors/user-facing-message";
import {
  NOTHING_ON_FILE,
  formatPlayerDescription,
  spokenFromWritten,
} from "@/lib/players/player-description";

/**
 * NEO-856 — Admin → Caption Words: the three lists the sticker caption
 * generator reads.
 *
 * Jason: "I would suggest we build a table in the admin section that holds
 * these accepted abbreviations for captions and only use those", and "we will
 * need a list of 'droppable' words, Dual would be on that list... We can add to
 * that list over time." Player short names (Pete Crow-Armstrong to PCA) are the
 * third list. The rules live in `convex/lib/stickerCaption.ts`; this screen only
 * keeps the words. A saved caption is never rewritten when a word changes.
 *
 * Modelled on Tags (`TagManagement`): same row shell, same live region, same
 * refusal slot, with each section adding an Add form under its rows.
 *
 * ## What each screen state says
 * Every refusal is the server's own sentence (a ConvexError string), shown as
 * it arrives in an alert under the field group that caused it, with the fields
 * marked invalid and described by it. The one refusal made here is a missing
 * player, since there is nothing to send without one.
 *
 * ## Keyboard
 * Enter in an Add or Edit field saves; Escape in an Edit field puts it back.
 * Focus always lands on a control that still exists: Edit after a save or a
 * cancel, the row that took a removed one's place (or the Add field when the
 * list is now empty) after a Remove, the first Add field after an Add. Picking
 * a player moves focus to the short name; Change player moves it back to the
 * search.
 *
 * ## Names
 * Buttons name the word they act on ("Remove Diamond King"). A droppable word
 * is named "droppable Dual", because the same word can also be an abbreviation
 * and two "Remove Dual" buttons would be one name. Two listed players with one
 * name are told apart by the facts the app already shows for namesakes (birth
 * year and career line, `lib/players/player-description.ts`), said on screen and
 * in the buttons' names ("Remove Bob Allen, born 1990, Dodgers 2014 to 2019"); two
 * that still read alike take "(1 of 2)". A name held by one player stays bare.
 */

interface CaptionWordsList {
  abbreviations: Array<{ id: Id<"captionWords">; name: string; short: string }>;
  players: Array<{
    id: Id<"captionWords">;
    playerId: Id<"players">;
    playerName: string;
    short: string;
    /** Set only on a player whose name another listed player has. */
    birthYear?: number;
    careerSummary?: string;
  }>;
  droppable: Array<{ id: Id<"captionWords">; name: string }>;
}

const SAVE_FALLBACK = "Couldn't save that. Try again.";
const REMOVE_FALLBACK = "Couldn't remove that. Try again.";
const PICK_A_PLAYER = "Pick a player first.";

type FocusTarget = "primary" | "input" | "remove" | "add" | "add-lead";

interface FieldSpec {
  key: string;
  placeholder: string;
  /** The Add form's accessible name for this field. */
  addLabel: string;
  /** An Edit field's accessible name, from the word's subject. */
  editLabel: (subject: string) => string;
}

interface SectionRow {
  id: string;
  /** What button and field names say the row is: "Diamond King", "droppable Dual". */
  subject: string;
  summary: ReactNode;
  values: Record<string, string>;
  /** Shown above the Edit fields, for what an edit cannot change (the player). */
  editLead?: ReactNode;
}

/** What the lead's own field says about the refusal made for it. */
interface LeadA11y {
  invalid: boolean;
  describedBy: string | undefined;
}

interface AddLead {
  node: (a11y: LeadA11y) => ReactNode;
  /** The refusal made here when the lead has no answer yet; null when ready. */
  missing: string | null;
  onAdded: () => void;
  /** A request to move focus; a new `n` is a new request. */
  focusAsk: { target: "add" | "add-lead"; n: number } | null;
}

const fieldClass = "min-w-0 flex-1 basis-40 px-3 py-2 text-base";

/** Focus a target, or the first field inside a wrapper that holds one. */
function focusTarget(el: HTMLElement | null | undefined) {
  if (!el) return false;
  const inner =
    el instanceof HTMLInputElement || el instanceof HTMLButtonElement
      ? el
      : el.querySelector<HTMLElement>("input, button");
  focusWithoutOpening(inner ?? el);
  return true;
}

interface RowProps {
  row: SectionRow;
  fields: FieldSpec[];
  onSave: (id: string, values: Record<string, string>) => Promise<void>;
  onRemove: (id: string) => Promise<void>;
  /** Called before the remove is sent: the list can update before the promise settles. */
  onRemoving: (id: string) => void;
  /** Called when the remove was refused, so the row is still there. */
  onRemoveFailed: () => void;
}

function CaptionRow({
  row,
  fields,
  onSave,
  onRemove,
  onRemoving,
  onRemoveFailed,
}: RowProps) {
  const [editing, setEditing] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<null | "save" | "remove">(null);
  const [error, setError] = useState<string | null>(null);
  const rowRef = useRef<HTMLLIElement | null>(null);
  const focusRef = useRef<FocusTarget | null>(null);
  const errorId = useId();

  // Focus lands once the control it names exists. While a write is in flight
  // the buttons are aria-disabled, not disabled, so they still take focus.
  useEffect(() => {
    const want = focusRef.current;
    if (!want) return;
    const el = rowRef.current?.querySelector<HTMLElement>(
      `[data-caption-focus="${want}"]`,
    );
    if (!el) return;
    focusRef.current = null;
    el.focus();
  });

  const startEditing = () => {
    if (busy) return;
    setError(null);
    setDrafts(row.values);
    setEditing(true);
    focusRef.current = "input";
  };

  const stopEditing = () => {
    if (busy) return;
    focusRef.current = "primary";
    setEditing(false);
    setDrafts({});
    setError(null);
  };

  const save = async () => {
    if (busy) return;
    if (fields.every((f) => (drafts[f.key] ?? "") === row.values[f.key])) {
      stopEditing();
      return;
    }
    setBusy("save");
    setError(null);
    try {
      await onSave(row.id, drafts);
      setEditing(false);
      setDrafts({});
      focusRef.current = "primary";
    } catch (err) {
      setError(userFacingMessage(err, SAVE_FALLBACK));
      focusRef.current = "input";
    } finally {
      setBusy(null);
    }
  };

  const remove = async () => {
    if (busy) return;
    setBusy("remove");
    setError(null);
    // The row and its place are recorded now, not once the write resolves: the
    // list can drop the row (and unmount this component) before the promise does.
    onRemoving(row.id);
    try {
      await onRemove(row.id);
    } catch (err) {
      onRemoveFailed();
      setError(userFacingMessage(err, REMOVE_FALLBACK));
      focusRef.current = "remove";
    } finally {
      setBusy(null);
    }
  };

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
      className="flex flex-wrap items-center gap-x-4 gap-y-3 rounded-lg border border-rule bg-raised-deep/40 p-4 shadow-offset"
    >
      {editing ? (
        <div className="min-w-0 flex-1 basis-80 space-y-2">
          {row.editLead}
          <div className="flex flex-wrap items-center gap-2">
            {fields.map((field, i) => (
              <Input
                key={field.key}
                bare
                type="text"
                value={drafts[field.key] ?? ""}
                placeholder={field.placeholder}
                readOnly={busy !== null}
                aria-label={field.editLabel(row.subject)}
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? errorId : undefined}
                data-caption-focus={i === 0 ? "input" : undefined}
                className={fieldClass}
                onChange={(e) => {
                  setDrafts((d) => ({ ...d, [field.key]: e.target.value }));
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
            ))}
            <NeonButton
              type="button"
              aria-label={`Save ${row.subject}`}
              aria-disabled={busy !== null || undefined}
              onClick={() => void save()}
            >
              {busy === "save" ? "Saving…" : "Save"}
            </NeonButton>
            <NeonButton
              type="button"
              variant="negative"
              outline
              aria-label={`Cancel editing ${row.subject}`}
              aria-disabled={busy !== null || undefined}
              onClick={stopEditing}
            >
              Cancel
            </NeonButton>
          </div>
          {alert}
        </div>
      ) : (
        <>
          <div className="min-w-0 flex-1 basis-56 text-sm wrap-anywhere">
            {row.summary}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <NeonButton
              type="button"
              variant="secondary"
              outline
              data-caption-focus="primary"
              aria-label={`Edit ${row.subject}`}
              aria-disabled={busy !== null || undefined}
              onClick={startEditing}
            >
              Edit
            </NeonButton>
            <NeonButton
              type="button"
              variant="negative"
              outline
              data-caption-focus="remove"
              aria-label={`Remove ${row.subject}`}
              aria-disabled={busy !== null || undefined}
              onClick={() => void remove()}
            >
              {busy === "remove" ? "Removing…" : "Remove"}
            </NeonButton>
          </div>
          {alert}
        </>
      )}
    </li>
  );
}

interface SectionProps {
  heading: string;
  emptyText: string;
  addButton: string;
  fields: FieldSpec[];
  rows: SectionRow[];
  addLead?: AddLead;
  onSave: (id: string | null, values: Record<string, string>) => Promise<void>;
  onRemove: (id: string) => Promise<void>;
}

function CaptionSection({
  heading,
  emptyText,
  addButton,
  fields,
  rows,
  addLead,
  onSave,
  onRemove,
}: SectionProps) {
  const headingId = useId();
  const errorId = useId();
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [rawError, setRawError] = useState<string | null>(null);
  // True while the shown refusal is the missing lead's own; it clears the
  // moment the lead is answered (a player picked), not only on typing.
  const [leadError, setLeadError] = useState(false);
  const error = leadError && !addLead?.missing ? null : rawError;
  // The missing-player refusal belongs to the player search, every other one to the fields.
  const leadInvalid = error !== null && leadError;
  const setError = (message: string | null, fromLead = false) => {
    setRawError(message);
    setLeadError(fromLead);
  };
  const sectionRef = useRef<HTMLElement | null>(null);
  const focusRef = useRef<FocusTarget | null>(null);
  // Where focus goes once a removed row is gone: the one that took its place.
  const removedRef = useRef<{ id: string; index: number } | null>(null);
  const askSeenRef = useRef(0);

  useEffect(() => {
    const root = sectionRef.current;
    const gone = removedRef.current;
    if (gone && !rows.some((r) => r.id === gone.id)) {
      removedRef.current = null;
      const primaries = Array.from(
        root?.querySelectorAll<HTMLElement>('[data-caption-focus="primary"]') ??
          [],
      );
      const next = primaries[Math.min(gone.index, primaries.length - 1)];
      if (next) next.focus();
      else focusRef.current = addLead ? "add-lead" : "add";
    }
    const ask = addLead?.focusAsk;
    if (ask && ask.n !== askSeenRef.current) {
      askSeenRef.current = ask.n;
      focusRef.current = ask.target;
    }
    const want = focusRef.current;
    if (!want) return;
    if (
      focusTarget(
        root?.querySelector<HTMLElement>(`[data-caption-focus="${want}"]`),
      )
    ) {
      focusRef.current = null;
    }
  });

  const add = async () => {
    if (busy) return;
    if (addLead?.missing) {
      setError(addLead.missing, true);
      focusRef.current = "add-lead";
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onSave(null, drafts);
      setDrafts({});
      addLead?.onAdded();
      focusRef.current = addLead ? "add-lead" : "add";
    } catch (err) {
      setError(userFacingMessage(err, SAVE_FALLBACK));
      focusRef.current = "add";
    } finally {
      setBusy(false);
    }
  };

  return (
    <section ref={sectionRef} aria-labelledby={headingId} className="space-y-3">
      <h3 id={headingId} className="text-lg font-semibold">
        {heading}
      </h3>

      {rows.length === 0 ? (
        <p className="text-sm text-ink-2">{emptyText}</p>
      ) : (
        <ul aria-label={heading} className="space-y-3">
          {rows.map((row) => (
            <CaptionRow
              key={row.id}
              row={row}
              fields={fields}
              onSave={onSave}
              onRemove={onRemove}
              onRemoving={(id) => {
                removedRef.current = {
                  id,
                  index: rows.findIndex((r) => r.id === id),
                };
              }}
              onRemoveFailed={() => {
                removedRef.current = null;
              }}
            />
          ))}
        </ul>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {addLead && (
          <div
            data-caption-focus="add-lead"
            className="flex min-w-0 flex-1 basis-56 items-center gap-2"
          >
            {addLead.node({
              invalid: leadInvalid,
              describedBy: leadInvalid ? errorId : undefined,
            })}
          </div>
        )}
        {fields.map((field, i) => (
          <Input
            key={field.key}
            bare
            type="text"
            value={drafts[field.key] ?? ""}
            placeholder={field.placeholder}
            readOnly={busy}
            aria-label={field.addLabel}
            aria-invalid={error && !leadInvalid ? true : undefined}
            aria-describedby={error && !leadInvalid ? errorId : undefined}
            data-caption-focus={i === 0 ? "add" : undefined}
            className={fieldClass}
            onChange={(e) => {
              setDrafts((d) => ({ ...d, [field.key]: e.target.value }));
              if (error) setError(null);
            }}
            onKeyDown={(e) => {
              if (e.key !== "Enter") return;
              e.preventDefault();
              void add();
            }}
          />
        ))}
        <NeonButton
          type="button"
          aria-disabled={busy || undefined}
          onClick={() => void add()}
        >
          {busy ? "Adding…" : addButton}
        </NeonButton>
        <p
          id={errorId}
          role="alert"
          className="basis-full text-sm text-neon-pink-text wrap-anywhere empty:hidden"
        >
          {error}
        </p>
      </div>
    </section>
  );
}

/** How a listed player is named: on screen (`detail`), and in a button's name (`subject`). */
interface PlayerLabel {
  subject: string;
  /** Said on screen under the name; null for a name no other listed player has. */
  detail: string | null;
}

/**
 * Two listed players with one name read alike, so each carries the facts the
 * app already shows for namesakes (`formatPlayerDescription`: birth year, then
 * the ranked career line) on screen and, spoken (`spokenFromWritten`), in its
 * buttons' names. Players who still read alike take "(1 of 2)" by position in
 * the list, the way the Players screen does. A name one player holds stays bare.
 */
function playerLabelsFor(
  players: CaptionWordsList["players"],
): Map<string, PlayerLabel> {
  const byName = new Map<string, CaptionWordsList["players"]>();
  for (const p of players)
    byName.set(p.playerName, [...(byName.get(p.playerName) ?? []), p]);
  const labels = new Map<string, PlayerLabel>();
  for (const [name, group] of byName) {
    if (group.length === 1) {
      labels.set(group[0].id, { subject: name, detail: null });
      continue;
    }
    const written = group.map(
      (p) =>
        formatPlayerDescription({
          birthYear: p.birthYear,
          career: p.careerSummary,
        }) || NOTHING_ON_FILE,
    );
    group.forEach((p, i) => {
      const alike = written.filter((w) => w === written[i]).length > 1;
      const ordinal = alike ? ` (${i + 1} of ${group.length})` : "";
      const spoken =
        written[i] === NOTHING_ON_FILE
          ? written[i].toLowerCase()
          : spokenFromWritten(written[i]);
      labels.set(p.id, {
        subject: `${name}, ${spoken}${ordinal}`,
        detail: `${written[i]}${ordinal}`,
      });
    });
  }
  return labels;
}

function PlayerShortNames({
  players,
  labels,
  onSave,
  onRemove,
}: {
  players: CaptionWordsList["players"];
  labels: Map<string, PlayerLabel>;
  onSave: (
    id: string | null,
    player: { id: Id<"players">; name: string } | null,
    values: Record<string, string>,
  ) => Promise<void>;
  onRemove: (id: string) => Promise<void>;
}) {
  const [picked, setPicked] = useState<{
    id: Id<"players">;
    name: string;
  } | null>(null);
  // Remounts the search after a pick is cleared, so its text starts empty.
  const [generation, setGeneration] = useState(0);
  const [ask, setAsk] = useState<AddLead["focusAsk"]>(null);
  const askFocus = (target: "add" | "add-lead") =>
    setAsk((prev) => ({ target, n: (prev?.n ?? 0) + 1 }));

  return (
    <CaptionSection
      heading="Player Short Names"
      emptyText="No player short names yet."
      addButton="Add short name"
      fields={[
        {
          key: "short",
          placeholder: "Short name",
          // Names the player once one is picked, so the field says whose short name it is.
          addLabel: picked
            ? `Short name for ${picked.name}`
            : "Short name for the player",
          editLabel: (subject) => `Short name of ${subject}`,
        },
      ]}
      rows={players.map((p) => {
        const label = labels.get(p.id);
        return {
          id: p.id,
          subject: label?.subject ?? p.playerName,
          summary: (
            <PairSummary
              left={p.playerName}
              detail={label?.detail ?? null}
              short={p.short}
            />
          ),
          values: { short: p.short },
          editLead: (
            <span className="block text-sm wrap-anywhere">
              <span className="font-medium">{p.playerName}</span>
              {label?.detail ? (
                <span className="block text-ink-2">{label.detail}</span>
              ) : null}
            </span>
          ),
        };
      })}
      addLead={{
        missing: picked ? null : PICK_A_PLAYER,
        focusAsk: ask,
        onAdded: () => {
          setPicked(null);
          setGeneration((g) => g + 1);
        },
        node: (lead) =>
          picked ? (
            <>
              <span className="min-w-0 rounded-full border border-control bg-chip-strong px-3 py-1 text-sm font-semibold text-ink wrap-anywhere">
                {picked.name}
              </span>
              <NeonButton
                type="button"
                variant="secondary"
                outline
                onClick={() => {
                  setPicked(null);
                  setGeneration((g) => g + 1);
                  askFocus("add-lead");
                }}
              >
                Change player
              </NeonButton>
            </>
          ) : (
            <PlayerAutocomplete
              key={generation}
              label="Find a player"
              placeholder="Find a player"
              className="min-w-0 flex-1"
              aria-invalid={lead.invalid || undefined}
              aria-describedby={lead.describedBy}
              onSelect={(player) => {
                setPicked({ id: player._id, name: player.name });
                askFocus("add");
              }}
            />
          ),
      }}
      onSave={(id, values) => onSave(id, picked, values)}
      onRemove={onRemove}
    />
  );
}

function PairSummary({
  left,
  short,
  detail = null,
}: {
  left: string;
  short: string;
  detail?: string | null;
}) {
  return (
    <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <span className="font-medium text-foreground">{left}</span>
      {detail ? <span className="text-ink-2">{detail}</span> : null}
      <span aria-hidden className="text-ink-3">
        →
      </span>
      <span className="sr-only">shortens to</span>
      <span className="inline-flex max-w-full rounded-full border border-control bg-chip-strong px-3 py-1 text-sm font-semibold text-ink wrap-anywhere">
        {short}
      </span>
    </span>
  );
}

export default function CaptionWordManagement() {
  const list = useQuery(api.captionWords.list, {}) as
    CaptionWordsList | undefined;
  const saveAbbreviation = useMutation(api.captionWords.saveAbbreviation);
  const savePlayer = useMutation(api.captionWords.savePlayer);
  const saveDroppable = useMutation(api.captionWords.saveDroppable);
  const remove = useMutation(api.captionWords.remove);

  const [notice, setNotice] = useState("");
  const playerLabels = playerLabelsFor(list?.players ?? []);

  // Each write empties the live region first, so a repeat of the same
  // sentence is announced again.
  const announce = async (write: () => Promise<unknown>, message: string) => {
    setNotice("");
    await write();
    setNotice(message);
  };

  const removeWord = (id: string, message: string) =>
    announce(() => remove({ id: id as Id<"captionWords"> }), message);

  return (
    <div className="space-y-8">
      <span role="status" aria-live="polite" className="sr-only">
        {notice}
      </span>

      {list === undefined ? (
        <p role="status" className="text-sm text-ink-3">
          Loading caption words…
        </p>
      ) : (
        <>
          <CaptionSection
            heading="Abbreviations"
            emptyText="No abbreviations yet."
            addButton="Add abbreviation"
            fields={[
              {
                key: "name",
                placeholder: "Word to shorten",
                addLabel: "Word to shorten",
                editLabel: (subject) => `Rename ${subject}`,
              },
              {
                key: "short",
                placeholder: "Shortened to",
                addLabel: "Shortened to",
                editLabel: (subject) => `Short form of ${subject}`,
              },
            ]}
            rows={list.abbreviations.map((a) => ({
              id: a.id,
              subject: a.name,
              summary: <PairSummary left={a.name} short={a.short} />,
              values: { name: a.name, short: a.short },
            }))}
            onSave={(id, values) => {
              const name = values.name ?? "";
              const short = values.short ?? "";
              return announce(
                () =>
                  saveAbbreviation(
                    id
                      ? { id: id as Id<"captionWords">, name, short }
                      : { name, short },
                  ),
                `${id ? "Saved" : "Added"} ${name.trim()}.`,
              );
            }}
            onRemove={(id) =>
              removeWord(
                id,
                `Removed ${list.abbreviations.find((a) => a.id === id)?.name ?? "it"}.`,
              )
            }
          />

          <PlayerShortNames
            players={list.players}
            labels={playerLabels}
            onSave={(id, player, values) => {
              const row = id
                ? list.players.find((p) => p.id === id)
                : undefined;
              const playerId = row?.playerId ?? player?.id;
              const playerName = row
                ? (playerLabels.get(row.id)?.subject ?? row.playerName)
                : (player?.name ?? "");
              // The Add form refuses a missing player before it gets here.
              if (!playerId) return Promise.reject(new Error("No player"));
              const short = values.short ?? "";
              return announce(
                () =>
                  savePlayer(
                    id
                      ? { id: id as Id<"captionWords">, playerId, short }
                      : { playerId, short },
                  ),
                `${id ? "Saved" : "Added"} short name for ${playerName}.`,
              );
            }}
            onRemove={(id) =>
              removeWord(
                id,
                `Removed short name for ${playerLabels.get(id)?.subject ?? "player"}.`,
              )
            }
          />

          <CaptionSection
            heading="Droppable Words"
            emptyText="No droppable words yet."
            addButton="Add droppable word"
            fields={[
              {
                key: "name",
                placeholder: "Word to drop",
                addLabel: "Word to drop",
                editLabel: (subject) => `Rename ${subject}`,
              },
            ]}
            rows={list.droppable.map((d) => ({
              id: d.id,
              subject: `droppable ${d.name}`,
              summary: (
                <span className="font-medium text-foreground">{d.name}</span>
              ),
              values: { name: d.name },
            }))}
            onSave={(id, values) => {
              const name = values.name ?? "";
              return announce(
                () =>
                  saveDroppable(
                    id ? { id: id as Id<"captionWords">, name } : { name },
                  ),
                `${id ? "Saved" : "Added"} ${name.trim()}.`,
              );
            }}
            onRemove={(id) =>
              removeWord(
                id,
                `Removed ${list.droppable.find((d) => d.id === id)?.name ?? "it"}.`,
              )
            }
          />
        </>
      )}
    </div>
  );
}
