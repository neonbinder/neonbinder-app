import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router";
import NeonButton from "@/components/modules/NeonButton";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { LABEL, SELECT_PANEL } from "@/app/collection/prototypes/p1/ui";
import { SkeletonBars } from "@/app/collection/final/catalog/Skeleton";
import { setLabel, variantLabel } from "@/app/collection/final/data/labels";
import { isCommonPriceRefusal, useCommonPrices, writeErrorMessage } from "@/app/collection/final/data/store";
import CommonPriceHold from "@/app/collection/final/inventory/CommonPriceHold";
import { variantWords } from "@/lib/collection/variant-words";

type Mine = FunctionReturnType<typeof api.collectionRequests.mine>[number];

/** Where an added request's card or set opens in the collection: ids only, the same URL a search jump writes. */
function collectionHref(r: Mine): string | null {
  if (r.status !== "added") return null;
  if (r.kind === "card" && r.addedCardId) return `/collection?${new URLSearchParams({ tab: "checklists", card: r.addedCardId })}`;
  if (r.kind === "set" && r.addedSetId) return `/collection?${new URLSearchParams({ tab: "checklists", set: r.addedSetId })}`;
  return null;
}

/**
 * NEO-361, moved onto the request thread by NEO-720 — a card or set request's
 * own panel: the leftovers of an added set to file by hand, and Withdraw
 * (waiting) or Remove (declined), which deletes the cards it made and every
 * copy of them behind a confirm that says how many; and, once it is added, a
 * link to the card or set in the collection. The collector's notes and
 * the crew's note read as messages in the thread, so they are not repeated here.
 */
export function CardSetPanel({ id }: { id: string }) {
  const mine = useQuery(api.collectionRequests.mine, {});
  if (mine === undefined) return <SkeletonBars rows={2} />;
  const request = mine.find((r) => String(r._id) === id);
  if (!request) return null;
  return <Panel request={request} />;
}

function Panel({ request: r }: { request: Mine }) {
  const withdraw = useMutation(api.collectionRequests.withdraw);
  const [confirming, setConfirming] = useState(false);
  const keepButton = useRef<HTMLButtonElement>(null);
  const askButton = useRef<HTMLButtonElement>(null);
  const warningId = useId();
  // The keyboard follows the question: onto "Keep it" (Enter never destroys
  // by default), and back to the ask when kept.
  const opened = useRef(false);
  useEffect(() => {
    if (confirming) keepButton.current?.focus();
    else if (opened.current) askButton.current?.focus();
    opened.current = confirming;
  }, [confirming]);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const leftovers = r.status === "added" && r.kind === "set" && r.privateSetId && r.cards > 0;
  const verb = r.status === "waiting" ? "Withdraw" : "Remove";

  const goes =
    r.copies === 0
      ? r.kind === "set" && r.cards > 0
        ? `The ${r.cards === 1 ? "card you filed from it goes" : `${r.cards} cards you filed from it go`} too.`
        : "You don't have any copies of it filed."
      : `Your ${r.copies === 1 ? "copy" : `${r.copies} copies`} of ${r.kind === "set" ? "its cards" : "it"} ${
          r.copies === 1 ? "goes" : "go"
        } too.`;

  const run = async () => {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try {
      // The request goes with it; the thread around this panel says so and takes the keyboard.
      await withdraw({ requestId: r._id });
    } catch (err) {
      setProblem(writeErrorMessage(err));
      setBusy(false);
    }
  };

  const declined = r.status === "declined" || r.status === "closed";
  const seeIt = collectionHref(r);
  // An added request with nothing left to file and nowhere to open it has nothing to show.
  if (!leftovers && !seeIt && r.status === "added") return null;

  return (
    <div className="space-y-2 rounded-md border border-rule-strong px-3 py-2">
      {declined && <p className="text-xs text-ink-3">It stays in your collection, just for you.</p>}
      {seeIt && (
        <Link to={seeIt} className="inline-flex min-h-6 items-center rounded-sm text-sm text-neon-blue-text max-sm:min-h-11 underline underline-offset-2 focus-outline">
          See it in your binder
        </Link>
      )}
      {leftovers && <Leftovers privateSetId={r.privateSetId!} count={r.cards} />}
      {r.status !== "added" &&
        (confirming ? (
          <div
            role="group"
            aria-label={`${verb} ${r.label}?`}
            aria-describedby={warningId}
            className="space-y-2 rounded-md border border-neon-pink/50 p-2"
            onKeyDown={(e) => {
              if (e.key !== "Escape") return;
              // Escape answers the question, never the dialog behind it.
              e.preventDefault();
              if (!busy) setConfirming(false);
            }}
          >
            <p id={warningId} className="text-sm text-ink">
              {verb} this request? {goes} This can&apos;t be undone.
            </p>
            <div className="flex flex-wrap justify-end gap-2">
              <NeonButton
                ref={keepButton}
                type="button"
                variant="secondary"
                outline
                onClick={() => !busy && setConfirming(false)}
                aria-disabled={busy || undefined}
              >
                Keep it
              </NeonButton>
              <NeonButton type="button" variant="negative" onClick={() => void run()} aria-disabled={busy || undefined}>
                {busy ? `${verb === "Withdraw" ? "Withdrawing" : "Removing"}…` : verb}
              </NeonButton>
            </div>
          </div>
        ) : (
          <div className="flex justify-end">
            <NeonButton
              ref={askButton}
              type="button"
              variant="negative"
              outline
              aria-label={`${verb} ${r.label}`}
              onClick={() => setConfirming(true)}
            >
              {verb}
            </NeonButton>
          </div>
        ))}
      {/* Mounted from the start so it is announced; empty, it hides itself. */}
      <p role="alert" className="text-sm text-neon-pink-text empty:hidden">
        {problem}
      </p>
    </div>
  );
}

/** The cards from an added set that didn't match on their own: pick which NB card each one is. */
function Leftovers({ privateSetId, count }: { privateSetId: Id<"privateSets">; count: number }) {
  const cards = useQuery(api.collectionRequests.privateSetCards, { privateSetId });
  // A filed card leaves the list under the keyboard: land on the block, and say so.
  const block = useRef<HTMLDivElement>(null);
  const [filed, setFiled] = useState<string | null>(null);
  return (
    <div ref={block} tabIndex={-1} className="space-y-2 rounded-md border border-dashed border-neon-blue/60 p-2 focus-outline">
      <p className="text-sm text-ink-2">
        {count === 1 ? "One of your cards" : `${count} of your cards`} from it didn&apos;t match on their own. Pick which card each one is.
      </p>
      {cards === undefined ? (
        <SkeletonBars rows={2} />
      ) : (
        <ul className="space-y-2">
          {cards.map((c) => (
            <Leftover
              key={c._id}
              id={c._id}
              label={`${c.variantName ? `${c.variantName} ` : ""}#${c.cardNumber} ${c.player}`}
              onFiled={(label) => {
                setFiled(`Filed ${label}.`);
                block.current?.focus();
              }}
            />
          ))}
        </ul>
      )}
      <p role="status" className="text-sm text-neon-green-text">
        {filed ?? ""}
      </p>
    </div>
  );
}

function Leftover({ id, label, onFiled }: { id: Id<"privateCards">; label: string; onFiled: (label: string) => void }) {
  const candidates = useQuery(api.collectionRequests.fileCandidates, { privateCardId: id });
  const fileAs = useMutation(api.collectionRequests.fileAs);
  const [pick, setPick] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // NEO-844: filing puts copies from a box onto a card with a variant, so it needs that
  // checklist's common price. The server refuses without one; the choices show in place.
  const [held, setHeld] = useState(false);
  const holdRef = useRef<HTMLDivElement>(null);
  const fileButton = useRef<HTMLButtonElement>(null);
  const picked = candidates?.find((c) => c._id === pick);
  const hold = held && picked?.variant ? { variantId: picked.variant._id, title: holdTitle(picked) } : null;
  const prices = useCommonPrices(hold ? [hold.variantId] : null);
  const priced = hold !== null && prices !== undefined && typeof prices[hold.variantId] === "number";
  const shown = hold !== null && !priced;
  // The keyboard was last in the note (a disabled pick may let focus fall to the page before the note goes).
  const inNote = useRef(false);
  const wasShown = useRef(false);
  const asked = useRef(false);
  // Refused: the keyboard goes to the first choice once it is drawn. Priced: the note goes, and
  // the keyboard returns to the action that was held (never pressed). Focus the collector moved
  // elsewhere is left alone.
  useEffect(() => {
    if (shown) {
      wasShown.current = true;
      if (prices === undefined || asked.current) return;
      const first = holdRef.current?.querySelector<HTMLElement>("button");
      if (first) {
        first.focus();
        asked.current = true;
      }
      return;
    }
    asked.current = false;
    if (!wasShown.current) return;
    wasShown.current = false;
    const active = document.activeElement;
    if (inNote.current && (!active || active === document.body)) fileButton.current?.focus();
    inNote.current = false;
  }, [shown, prices]);
  const file = async () => {
    if (!pick || busy) return;
    setBusy(true);
    setProblem(null);
    setHeld(false);
    try {
      await fileAs({ privateCardId: id, cardId: pick as Id<"cardChecklist"> });
      onFiled(label);
    } catch (err) {
      if (isCommonPriceRefusal(err)) {
        setHeld(true);
      } else {
        setProblem(writeErrorMessage(err));
      }
      setBusy(false);
    }
  };
  return (
    <li className="space-y-1">
      {candidates && candidates.length === 0 ? (
        <p className="text-sm text-ink-2">
          {label}: no card with that number in the set yet. It stays yours as it is.
        </p>
      ) : (
        <div className="flex flex-wrap items-end gap-2">
          <label className="block min-w-0 flex-1">
            <span className={LABEL}>{label} is</span>
            <select
              className={SELECT_PANEL}
              value={pick}
              disabled={!candidates}
              aria-busy={candidates === undefined || undefined}
              onChange={(e) => {
                setPick(e.target.value);
                setHeld(false);
              }}
            >
              <option value="">{candidates === undefined ? "Loading…" : "Pick the card"}</option>
              {candidates?.map((c) => (
                <option key={c._id} value={c._id}>
                  {[c.variant?.name, `#${c.cardNumber}`, c.cardName].filter(Boolean).join(" ")}
                </option>
              ))}
            </select>
          </label>
          <NeonButton
            ref={fileButton}
            type="button"
            variant="primary"
            aria-label={`File it: ${label}`}
            aria-disabled={!pick || busy || undefined}
            onClick={() => void file()}
          >
            File it
          </NeonButton>
        </div>
      )}
      {hold && shown && (
        <div
          onFocus={() => {
            inNote.current = true;
          }}
          onBlur={(e) => {
            // Focus handed to something else is the collector's; a blur to nowhere (a disabled pick) is not.
            if (e.relatedTarget) inNote.current = false;
          }}
        >
          <CommonPriceHold variantId={hold.variantId} title={hold.title} holdRef={holdRef} className="mt-2" />
        </div>
      )}
      <p role="alert" className="text-sm text-neon-pink-text empty:hidden">
        {problem}
      </p>
    </li>
  );
}

/** "<set> <variant>": what the common price is for ("1986 Topps Traded Base"). */
function holdTitle(card: FunctionReturnType<typeof api.collectionRequests.fileCandidates>[number]): string {
  const variant = card.variant
    ? variantLabel(
        variantWords({
          level: card.variant.level,
          kind: card.variant.kind,
          name: card.variant.name,
          insertName: card.variant.insert?.name ?? null,
          displayName: card.variant.displayName ?? null,
          insertDisplayName: card.variant.insertDisplayName ?? null,
        }),
      )
    : "";
  return [card.set ? setLabel(card.set) : "", variant].filter(Boolean).join(" ");
}
