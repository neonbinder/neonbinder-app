import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import { copyPreviewKey } from "@/components/modules/CardPhotoViewer/convexEdits";
import { CardPhoto } from "@/components/modules/CardPhotoViewer/EditedPhoto";
import NeonButton from "@/components/modules/NeonButton";
import { Autocomplete } from "@/components/primitives/Autocomplete";
import { Input } from "@/components/primitives/Input";
import CardFace from "../prototypes/_shared/CardFace";
import { LABEL, QUIET_BUTTON } from "../prototypes/p1/ui";
import Modal from "../prototypes/p2/Modal";
import { useSearchText } from "./catalog/search";
import { LoadingNote, SkeletonBars } from "./catalog/Skeleton";
import { printRunLabel, setAndVariant, setLabel, shortCardName, teamNames, variantLabel } from "./data/labels";
import {
  usePhotosOf,
  writeErrorMessage,
  type ChangeVersionExtension,
  type CopyVersions,
  type VersionCard,
  type VersionTarget,
} from "./data/store";
import type { Card, CardId, Copy, CopyId, SetRef, VariantId, VariantRef } from "./data/types";
import CommonPriceHold from "./inventory/CommonPriceHold";
import { startWrite, usePageApi } from "./pageApi";

/**
 * NEO-946 — Change version: a saved copy filed on the wrong checklist of its
 * set goes to the right one, photos and details with it. Pick the version,
 * then the card: the server's `match` (the one card there with the same
 * number) is preselected, and nothing else ever is. A number is often a
 * different player in an insert, so the card it will become is shown with its
 * name before the one confirm button, and a different name (the server's
 * `nameMismatch`) says so.
 *
 * Every rule is the server's (`convex/copyVersion`, through the store). While
 * the move saves, the dialog keeps what it was showing: the live reads change
 * under it the moment the copy moves.
 */
export default function ChangeVersionDialog({
  ext,
  copy,
  line,
  card,
  onClose,
  onChanged,
  fallbackFocus,
}: {
  ext: ChangeVersionExtension;
  /** The line as it was when the dialog opened: it may leave the list as the move lands. */
  copy: Copy;
  /** What the line is and where it lives ("Raw, Mint · Main"). */
  line: string;
  /** The card the copy is filed as now. */
  card: Card;
  onClose: () => void;
  /** The move landed: `next` is the card it is filed as, `copyId` the line the cards are now. */
  onChanged: (result: { copyId: CopyId; merged: boolean }, next: Card) => void;
  /** Where the keyboard goes on close when the button that opened the dialog is gone. */
  fallbackFocus?: () => HTMLElement | null;
}) {
  const api = usePageApi();
  const titleId = useId();
  const holdId = useId();
  const warnId = useId();
  const refusedId = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const holdRef = useRef<HTMLDivElement>(null);

  const [version, setVersion] = useState<VariantRef | null>(null);
  /** What is being typed in the Version field; null shows the picked version. */
  const [typed, setTyped] = useState<string | null>(null);
  const [picked, setPicked] = useState<VersionCard | null>(null);
  /** The collector asked for another card than the preselected one. */
  const [picking, setPicking] = useState(false);
  const [saving, setSaving] = useState<{ versions: CopyVersions; target: VersionTarget } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  /** The picked version that was waiting on a common price, so its arrival is said. */
  const [heldFor, setHeldFor] = useState<VariantId | null>(null);

  const liveVersions = ext.useVersions(copy.id);
  const liveTarget = ext.useTargetCard(copy.id, card.set, version);
  const needsPrice = ext.useNeedsCommonPrice(copy.homeKind === "box" ? copy.homeId : null, version?.id ?? null);
  const versions = saving ? saving.versions : liveVersions;
  const target = saving ? saving.target : liveTarget;
  const found = target && !(target instanceof Error) ? target : null;
  const chosen = version ? (picked ?? found?.match ?? null) : null;
  const held = !saving && needsPrice === true;
  const ready = !!chosen && needsPrice === false && !saving;
  if (version && held && heldFor !== version.id) setHeldFor(version.id);
  const priceSet = !!version && heldFor === version.id && needsPrice === false;

  const lines = useMemo(() => [copy], [copy]);
  const photos = usePhotosOf(lines)?.get(copy.id);

  // Closing the drawer (Back) unmounts this mid-save: the move still lands and is said, nothing reopens.
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const close = () => {
    if (!saving) onClose();
  };

  const pickVersion = (variant: VariantRef) => {
    if (saving) return;
    setTyped(null);
    setProblem(null);
    if (variant.id === version?.id) return;
    setVersion(variant);
    setPicked(null);
    setPicking(false);
    setHeldFor(null);
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (saving) return;
    const form = formRef.current;
    // Not ready yet: the keyboard goes to what's left to do. A version field
    // still being typed in isn't the pick, so nothing moves on it.
    if (typed !== null || !version || target === null || target instanceof Error) {
      form?.querySelector<HTMLElement>('[role="combobox"]')?.focus();
      return;
    }
    if (needsPrice) {
      holdRef.current?.querySelector<HTMLElement>("button:not(:disabled)")?.focus();
      return;
    }
    if (!chosen) {
      form?.querySelector<HTMLElement>("[data-card-search]")?.focus();
      return;
    }
    if (needsPrice === undefined || !found || !versions || versions instanceof Error) return;
    setProblem(null);
    setSaving({ versions, target: found });
    const ticket = startWrite(api);
    const next = chosen;
    void ext.change(copy, next).then(
      (result) => {
        ticket.done(
          `Changed to ${setAndVariant(next)} #${next.cardNumber}.${result.merged ? " It joined your matching line." : ""}`,
        );
        if (alive.current) onChanged(result, next);
      },
      (failure: unknown) => {
        if (!alive.current) {
          ticket.refused(writeErrorMessage(failure));
          return;
        }
        // Said here, beside the button, not on the drawer's status line behind.
        ticket.refusedElsewhere();
        setProblem(writeErrorMessage(failure));
        setSaving(null);
      },
    );
  };

  const usable = versions && !(versions instanceof Error) ? versions : null;
  const mismatch = chosen?.nameMismatch ?? null;
  const aboutCard = chosen
    ? `Will be filed as ${shortCardName(chosen)}, ${setAndVariant(chosen)}.${mismatch ? " Different name from yours." : ""}`
    : !usable || !version
      ? ""
      : target === undefined
        ? "Finding your card…"
        : found
          ? pickerIntro(found, card.cardNumber, usable.currentCardId)
          : "";
  const aboutPrice = version && held ? "Set a common price first." : priceSet ? "Price set." : "";
  const said = saving ? "Changing the version…" : [aboutCard, aboutPrice].filter(Boolean).join(" ");
  const describedBy = [mismatch ? warnId : null, held ? holdId : null].filter(Boolean).join(" ") || undefined;

  return (
    <Modal labelledBy={titleId} onClose={close} className="max-w-lg" fallbackFocus={fallbackFocus}>
      <form ref={formRef} onSubmit={submit} noValidate className="space-y-4 p-5">
        <h2
          id={titleId}
          tabIndex={-1}
          data-autofocus
          className="text-xl font-bold text-ink focus:outline-none"
        >
          Change version
        </h2>

        <div role="group" aria-label="Filed as" className="space-y-1.5">
          <h3 className="text-sm font-medium text-ink-2">Filed as</h3>
          <div className="flex flex-wrap items-start gap-3">
            {photos?.front || photos?.back ? (
              <div className="flex gap-2">
                {(["front", "back"] as const).map((side) => {
                  const shown = photos[side];
                  if (!shown) return null;
                  return (
                    <CardPhoto
                      key={side}
                      src={shown.thumbUrl}
                      alt={`${side === "front" ? "Front" : "Back"} of your copy`}
                      className="aspect-[5/7] h-28 w-auto shrink-0 rounded-sm border border-rule object-contain"
                      pending={shown.pending}
                      previewKey={copyPreviewKey(copy.id, side)}
                      chip={false}
                    />
                  );
                })}
              </div>
            ) : (
              <CardFace model={card} size="sm" />
            )}
            <CardWords card={card} note={line} />
          </div>
        </div>

        {versions === undefined ? (
          <div aria-busy="true">
            <SkeletonBars rows={2} />
            <LoadingNote>Loading versions…</LoadingNote>
          </div>
        ) : versions instanceof Error ? (
          <p role="alert" className="text-sm text-notice-danger-ink wrap-anywhere">
            {writeErrorMessage(versions)}
          </p>
        ) : versions === null ? (
          <p role="alert" className="text-sm text-ink-2">
            This copy can't switch versions.
          </p>
        ) : (
          <VersionField
            versions={versions}
            version={version}
            typed={typed}
            describedBy={version && (target === null || target instanceof Error) ? refusedId : undefined}
            onType={(next) => {
              if (!saving) setTyped(next);
            }}
            onPick={pickVersion}
          />
        )}

        {usable && version && (
          <>
            {target === undefined ? (
              <div aria-busy="true">
                <SkeletonBars rows={2} />
              </div>
            ) : target instanceof Error ? (
              <p id={refusedId} role="alert" className="text-sm text-notice-danger-ink wrap-anywhere">
                {writeErrorMessage(target)}
              </p>
            ) : target === null ? (
              <p id={refusedId} role="alert" className="text-sm text-ink-2">
                That version won't work for this copy. Pick another.
              </p>
            ) : (
              (!target.match || picking) && (
                <CardPicker
                  key={version.id}
                  ext={ext}
                  copyId={copy.id}
                  set={card.set}
                  variant={version}
                  number={card.cardNumber}
                  currentCardId={usable.currentCardId}
                  target={target}
                  chosenId={chosen?.id}
                  focusOnMount={picking}
                  onPick={(next) => {
                    if (saving) return;
                    setProblem(null);
                    setPicked(next);
                    setHeldFor(null);
                  }}
                />
              )
            )}
          </>
        )}

        {chosen && (
          <div role="group" aria-label="Will be filed as" className="space-y-1.5">
            <h3 className="text-sm font-medium text-ink-2">Will be filed as</h3>
            <div className="flex flex-wrap items-start gap-3">
              <CardFace model={chosen} size="sm" />
              <CardWords card={chosen} />
            </div>
            {mismatch && (
              <p
                id={warnId}
                className="rounded-md border border-notice-warn-rule bg-notice-warn-bg px-3 py-2 text-sm text-notice-warn-ink wrap-anywhere"
              >
                Different name! Yours is {mismatch.yours || "unnamed"}, this card is {mismatch.theirs || "unnamed"}.
              </p>
            )}
            {found?.match && !picking && (
              <button
                type="button"
                className={`${QUIET_BUTTON} -ml-2 max-sm:min-h-11`}
                onClick={() => {
                  if (!saving) setPicking(true);
                }}
              >
                Pick a different card
              </button>
            )}
          </div>
        )}

        {usable && (copy.quantity > 1 || (copy.homeKind === "box" && copy.minPrice !== undefined)) && (
          <p className="text-sm text-ink-2">
            {copy.quantity > 1 ? `All ${copy.quantity} copies on this line move together. ` : ""}
            {copy.homeKind === "box" && copy.minPrice !== undefined
              ? `Your price of $${copy.minPrice.toFixed(2)} stays on ${copy.quantity > 1 ? "these copies" : "this copy"}.`
              : ""}
          </p>
        )}

        {usable && version && held && (
          <CommonPriceHold
            variantId={version.id}
            title={`${setLabel(card.set)} ${variantLabel(version)}`}
            holdRef={holdRef}
            noteId={holdId}
            className=""
          />
        )}

        <p role="status" className="sr-only">
          {said}
        </p>
        {/* Always rendered: an alert added already full may go unheard. */}
        <p role="alert" className="text-sm text-notice-danger-ink wrap-anywhere empty:hidden">
          {problem}
        </p>

        <div className="flex flex-wrap justify-end gap-3">
          <NeonButton
            type="button"
            variant="negative"
            outline
            onClick={close}
            aria-disabled={!!saving || undefined}
            className="min-h-10 max-sm:min-h-11"
          >
            Cancel
          </NeonButton>
          {usable && (
            // aria-disabled, not disabled: it stays focusable, and a press goes to what's still to do.
            <NeonButton
              type="submit"
              variant="primary"
              aria-disabled={!ready || undefined}
              aria-busy={!!saving || undefined}
              aria-describedby={describedBy}
              // h-auto: a long version name wraps past the button's fixed height.
              className="h-auto min-h-10 max-w-full whitespace-normal py-2 max-sm:min-h-11"
            >
              {saving
                ? "Changing…"
                : version && chosen
                  ? `Change to ${variantLabel(version)} #${chosen.cardNumber}`
                  : "Change version"}
            </NeonButton>
          )}
        </div>
      </form>
    </Modal>
  );
}

/** A card said in three lines: who, which checklist, what team (and a note). */
function CardWords({ card, note }: { card: Card; note?: string }) {
  const run = printRunLabel(card);
  const teams = teamNames(card);
  return (
    <div className="min-w-40 flex-1 wrap-anywhere">
      <p className="text-base font-semibold text-ink">{shortCardName(card)}</p>
      <p className="text-sm text-ink-2">
        {setAndVariant(card)}
        {run ? ` ${run}` : ""}
      </p>
      {teams && <p className="text-sm text-ink-3">{teams}</p>}
      {note && <p className="mt-1 text-xs text-ink-3">{note}</p>}
    </div>
  );
}

type Version = CopyVersions["versions"][number];

/** The set's versions as a type-ahead: a set can have well over a hundred. */
function VersionField({
  versions,
  version,
  typed,
  describedBy,
  onType,
  onPick,
}: {
  versions: CopyVersions;
  version: VariantRef | null;
  typed: string | null;
  /** The line saying why the picked version won't do. */
  describedBy: string | undefined;
  onType: (typed: string | null) => void;
  onPick: (variant: VariantRef) => void;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const needle = typed?.trim().toLowerCase() ?? "";
  const items = needle
    ? versions.versions.filter((v) =>
        `${variantLabel(v.variant)} ${printRunLabel(v.variant) ?? ""}`.toLowerCase().includes(needle),
      )
    : versions.versions;
  return (
    <div ref={rootRef}>
      {/* The field carries its own name; a press on these words goes to it, as a label's would. */}
      <p
        aria-hidden="true"
        className={LABEL}
        onClick={() => rootRef.current?.querySelector<HTMLInputElement>("input")?.focus()}
      >
        Version
      </p>
      <Autocomplete<Version>
        label="Version"
        placeholder="Type to narrow the list"
        query={typed ?? (version ? variantLabel(version) : "")}
        onQueryChange={onType}
        items={items}
        getKey={(v) => v.variant.id}
        getLabel={(v) => variantLabel(v.variant)}
        getDescription={(v) =>
          [printRunLabel(v.variant), v.current ? "Filed here" : null].filter(Boolean).join(" · ") || undefined
        }
        onSelect={(v) => onPick(v.variant)}
        selectedKey={version?.id ?? ""}
        describedBy={describedBy}
        onDismiss={() => onType(null)}
        openOnEmpty
        selectOnFocus
        emptyMessage="No version by that name"
      />
      {versions.truncated && <p className="mt-1 text-xs text-ink-3">This set has more versions than fit here.</p>}
    </div>
  );
}

/** Whether the picker opens on the cards carrying the copy's number, not on a search. */
function listsSameNumber(target: VersionTarget, currentCardId: CardId): boolean {
  return !target.match && target.sameNumber.some((c) => c.id !== currentCardId);
}

/** The picker's opening line, said by the dialog's status too while no card is chosen. */
function pickerIntro(target: VersionTarget, number: string, currentCardId: CardId): string {
  if (target.match) return "Find your card.";
  if (listsSameNumber(target, currentCardId)) return `More than one card is #${number} there. Pick yours.`;
  return target.sameNumber.length === 0
    ? `No #${number} on that checklist. Find your card.`
    : "Pick the card you have.";
}

/**
 * The cards to pick from on one checklist: those with the copy's number, or a
 * search of the checklist (none or several share the number, or the collector
 * wants another card). The current card is listed but can't be picked.
 */
function CardPicker({
  ext,
  copyId,
  set,
  variant,
  number,
  currentCardId,
  target,
  chosenId,
  focusOnMount,
  onPick,
}: {
  ext: ChangeVersionExtension;
  copyId: CopyId;
  set: SetRef;
  variant: VariantRef;
  /** The copy's card number. */
  number: string;
  currentCardId: CardId;
  target: VersionTarget;
  chosenId: CardId | undefined;
  focusOnMount: boolean;
  onPick: (card: VersionCard) => void;
}) {
  const name = useId();
  const introId = useId();
  const [q, setQ] = useState("");
  const settled = useSearchText(q);
  const numbered = listsSameNumber(target, currentCardId);
  const showNumbered = numbered && settled === "";
  const search = ext.useSearchCards(copyId, set, showNumbered ? null : variant, settled);
  const found = search && !(search instanceof Error) ? search : null;
  const cards = showNumbered ? target.sameNumber : found?.cards;
  const searchRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (focusOnMount) searchRef.current?.focus();
  }, [focusOnMount]);

  // Said only: the list itself shows how many there are.
  const listed =
    q.trim() === settled && cards && cards.length > 0 ? `${cards.length} ${cards.length === 1 ? "card" : "cards"} listed.` : "";
  const state =
    q.trim() !== settled || (!showNumbered && search === undefined)
      ? "Searching…"
      : search instanceof Error
        ? writeErrorMessage(search)
        : search === null && !showNumbered
          ? "That checklist can't be searched for this copy."
          : cards?.length === 0
            ? settled
              ? `No card matches "${settled}" there.`
              : "No cards on that checklist yet."
            : showNumbered
              ? target.moreSameNumber
                ? `There are more #${number} cards. Search to find yours.`
                : ""
              : found?.truncated
                ? "More cards than fit. Type a number or name."
                : "";

  return (
    <fieldset className="min-w-0 space-y-2">
      <legend className={LABEL}>Which card is yours?</legend>
      <p id={introId} className="text-sm text-ink-2">
        {pickerIntro(target, number, currentCardId)}
      </p>
      <Input
        ref={searchRef}
        label="Search for your card"
        data-card-search
        type="search"
        aria-describedby={introId}
        autoComplete="off"
        placeholder="Number or name"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        // Enter here never confirms the move. Escape clears what was typed; the
        // next one closes the dialog.
        onKeyDown={(e) => {
          if (e.key === "Enter") e.preventDefault();
          if (e.key === "Escape" && q) {
            e.preventDefault();
            e.stopPropagation();
            setQ("");
          }
        }}
        className="w-full"
      />
      {cards && cards.length > 0 && (
        <ul className="max-h-60 divide-y divide-rule overflow-y-auto rounded-md border border-rule">
          {cards.map((c) => {
            const current = c.id === currentCardId;
            const more = [teamNames(c), printRunLabel(c), current ? "Filed here" : null].filter(Boolean).join(" · ");
            return (
              <li key={c.id}>
                <label
                  className={`flex min-h-11 items-start gap-2 px-3 py-2 text-sm ${current ? "" : "hover:bg-hover"}`}
                >
                  <input
                    type="radio"
                    name={name}
                    className="mt-0.5 h-4 w-4 shrink-0 accent-selection"
                    checked={chosenId === c.id}
                    disabled={current}
                    onChange={() => onPick(c)}
                  />
                  <span className="min-w-0 wrap-anywhere">
                    <span className={`block ${current ? "text-ink-3" : "text-ink"}`}>{shortCardName(c)}</span>
                    {more && <span className="block text-xs text-ink-3">{more}</span>}
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
      )}
      {/* Always rendered: a status added already full may go unheard. */}
      <p role="status" className="text-xs text-ink-3 wrap-anywhere">
        {listed && <span className="sr-only">{listed} </span>}
        {state}
      </p>
    </fieldset>
  );
}
