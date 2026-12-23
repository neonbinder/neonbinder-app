import { forwardRef, useEffect, useId, useMemo, useRef, useState } from "react";
import { ArchiveBoxIcon } from "@heroicons/react/24/outline";
import NeonButton from "@/components/modules/NeonButton";
import { Input } from "@/components/primitives/Input";
import { CHIP, CHIP_OFF, CHIP_ON, FOCUS, LABEL, SELECT, compareNumbers } from "../../prototypes/p1/ui";
import type { ChecklistProps } from "../Checklist";
import ChipGroup from "../ChipGroup";
import CommonPrice from "./CommonPrice";
import SyncButton from "./listing/SyncButton";
import { checklistGateLine, ChecklistGateText, gateNoteLabel, ListingGateNote, NO_COMMON_PRICE_LINE, useListingLock } from "./listing/ListingGate";
import { checklistCount, isComplete, totalKnown } from "../catalog/format";
import { copiesByCard, fold } from "../catalog/home";
import { SkeletonBars, SkeletonPips } from "../catalog/Skeleton";
import PrintPriceStickers from "../stickers/PrintPriceStickers";
import { checklistStickerCopies } from "../stickers/stickerPlan";
import { blockedMessage, pickFirstLabel, runPlan } from "../cards/model";
import { parseRange } from "../cards/range";
import { playerNames, shortCardName, teamNames } from "../data/labels";
import {
  useCollectionActions,
  useCommonPrices,
  useCopiesInVariant,
  useDefaultCondition,
  useVariantCards,
  useVariantCompletion,
} from "../data/store";
import type { Card, CardId } from "../data/types";
import { usePageApi } from "../pageApi";
import { comparePlayerNames } from "../playerName";
import QuantityRow, { PRICE_LOADING_MESSAGE, QuantityHeader } from "./QuantityRow";
import { useQuickEntry } from "./QuickEntry";
import { rangeWords } from "./targetBox";
import { QUICK_ENTRY_HINT_ID } from "./TargetBoxPicker";

/** The stock filter's three states: no filter, those in stock, those not. */
export type StockShow = "all" | "in" | "out";
const STOCK_OPTIONS: readonly { value: StockShow; label: string }[] = [
  { value: "all", label: "All" },
  { value: "in", label: "In stock" },
  { value: "out", label: "Not in stock" },
];
/** Keys that would move between the chips. */
const CHIP_KEYS = new Set(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"]);
type Sort = "checklist" | "number" | "player" | "team";

/**
 * NEO-364 (D9–D12) — a checklist on the inventory side: quick quantity
 * entry into the target box ("Adding to", above the Checklists).
 *
 * The tab shows what the dealer HAS, and adding is the lesser job. A row
 * reads "#12 Name, team", a chip per graded copy, the raw copies' price, and
 * a raw count with its +. Type, Tab, type, Tab: each field writes as it is
 * left, through the page's commit queue. No Have, Want or Trade here; a click
 * on the row, or its Details icon, opens the card for everything else (see
 * `QuantityRow`). The column headings ("Price", "Raw") sit once above the list.
 *
 * The controls: the in-list search (as the collection's), a stock filter
 * (NEO-844: All / In stock / Not in stock, across every box), Sort by
 * (checklist order, number, player, team), and
 * "Add a range to <box>", one copy of each card the range names ("1-20,
 * skip 12": `rangeWords` reads "skip" as the range reader's "-").
 *
 * The header's top right holds Sync (NEO-370): this set's counts, up to
 * every marketplace the collector lists on.
 *
 * The listing gate (NEO-370): a collector set up for syncing stocks a box
 * that lists on marketplaces only with a price on the cards. With no common
 * price for this checklist (and no price of their own on a quick count),
 * raising a count holds (a higher number, the +, "Add a range"), and a note
 * under Common price says why; every held control points at it. The server
 * refuses the same raises and allows the lowers.
 *
 * NEO-844: on this tab EVERY raise is held while the checklist has no common
 * price, whether or not the collector syncs (the note then says to set one
 * above, and never mentions marketplaces). While the price is still loading
 * nothing is raised and no note shows. Lowering a count always writes: taking
 * cards out is never blocked (Jason, 2026-11-01).
 *
 * The heading's subline names the target box too, so it is in sight beside
 * the checklist's name as well as on the sticky "Adding to" bar.
 *
 * Box copies only (the hard line): the rows, the "in stock" line and the
 * sleeve strip read `useCopiesInVariant` / `useVariantCompletion` on the
 * inventory side, never a binder copy.
 */
const InventoryChecklist = forwardRef<HTMLHeadingElement, ChecklistProps>(function InventoryChecklist(
  { variantId, title, priceTitle, actions, selectedCardId, highlightCardId, noteInHost },
  headingRef,
) {
  const api = usePageApi();
  const writes = useCollectionActions();
  const { box, hinted } = useQuickEntry();
  const cards = useVariantCards(variantId);
  const copies = useCopiesInVariant(variantId, "inventory");
  const completion = useVariantCompletion(variantId, "inventory");
  const boxName = box?.name ?? "the box";
  const hold = useChecklistHold(variantId);
  const { commonPrice, held, lockedBy, raiseHeld } = hold;

  const byCard = useMemo(() => copiesByCard(copies), [copies]);
  const stockedIds = useMemo(() => new Set(byCard.keys()), [byCard]);
  const inBoxIds = useMemo(() => {
    const out = new Set<CardId>();
    if (!box) return out;
    for (const copy of copies ?? []) if (copy.homeId === box.id && copy.quantity > 0) out.add(copy.cardId);
    return out;
  }, [copies, box]);
  const list = useMemo(() => cards ?? [], [cards]);

  const [stock, setStock] = useState<StockShow>("all");
  const [sort, setSort] = useState<Sort>("checklist");
  const [query, setQuery] = useState("");
  const [rangeText, setRangeText] = useState("");
  const [sharedPicks, setSharedPicks] = useState<Set<string>>(new Set());
  const rangeRef = useRef<HTMLInputElement>(null);
  const rangePreviewId = useId();
  const rangeErrorId = useId();

  const needle = fold(query).replace(/^#/, "");
  const filtered = list.filter((c) => {
    const owned = stockedIds.has(c.id);
    if (stock === "in" && !owned) return false;
    if (stock === "out" && owned) return false;
    if (!needle) return true;
    const hay = fold(`${c.cardNumber} ${playerNames(c)} ${teamNames(c)} ${c.cardVariation ?? ""} ${c.features.join(" ")}`);
    return needle.split(" ").every((t) => hay.includes(t));
  });
  const visible =
    sort === "checklist"
      ? filtered
      : [...filtered].sort((a, b) => {
          const byNumber = compareNumbers(a.cardNumber, b.cardNumber);
          if (sort === "number") return byNumber;
          // Players file by last name, then first (the card's first player;
          // the unnamed go last), as a collector's boxes are sorted.
          if (sort === "player") return comparePlayerNames(a.players[0]?.name, b.players[0]?.name) || byNumber;
          const ka = teamNames(a);
          const kb = teamNames(b);
          // Cards with no team known go last, in number order.
          if (!ka !== !kb) return ka ? -1 : 1;
          return ka.localeCompare(kb) || byNumber;
        });
  // NEO-831 — a sticker per copy held, of the cards shown, across every box (as the Show filter reads, NEO-844). Box copies only, never a binder's.
  const stickerCopies = checklistStickerCopies(visible, copies ?? []);
  const count =
    cards && copies
      ? checklistCount({
          shownBase: visible.filter((c) => !c.isVariation).length,
          shownAll: visible.length,
          base: list.filter((c) => !c.isVariation).length,
          all: list.length,
        })
      : null;

  // "Add a range": one copy of every card it names, whether or not the box
  // already holds some. A shared number still stops and asks.
  const range = rangeText.trim() ? parseRange(rangeWords(rangeText), list) : null;
  const plan = runPlan(range, sharedPicks, () => false);
  const { cards: rangeCards, toAdd, blocked } = plan;
  const alreadyHere = toAdd.filter((c) => inBoxIds.has(c.id)).length;

  const addRange = () => {
    if (blocked || toAdd.length === 0 || !box || held) return;
    const n = toAdd.length;
    const into = box;
    void api.run(
      () => writes.addMany(toAdd, into.id),
      () => `Added ${n} ${n === 1 ? "card" : "cards"} to ${into.name}, one each.`,
    );
    setRangeText("");
    setSharedPicks(new Set());
    rangeRef.current?.focus();
  };

  // --- Jump from search: bring the row into view and put the caret in its field ---
  const rowEls = useRef(new Map<CardId, HTMLLIElement>());
  const ready = cards !== undefined;
  const ringed = highlightCardId && list.some((c) => c.id === highlightCardId) ? highlightCardId : null;
  useEffect(() => {
    if (!ringed || !ready) return;
    const frame = requestAnimationFrame(() => {
      const el = rowEls.current.get(ringed);
      if (!el) return;
      el.scrollIntoView({ block: "center" });
      el.querySelector<HTMLElement>("input")?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [ringed, ready]);

  const headingId = `checklist-${variantId.replace(/[^a-zA-Z0-9_-]/g, "_")}`;

  return (
    <section aria-labelledby={headingId} className="space-y-4 rounded-lg bg-raised p-4 text-ink shadow-offset sm:p-6">
      <div className="min-w-0 space-y-2">
        {/* NEO-370 Rev 4: Sync sits at the top right, compact, out of the title's way. */}
        <div className="flex items-start gap-3">
          <h3
            id={headingId}
            ref={headingRef}
            tabIndex={-1}
            className="min-w-0 flex-1 rounded-sm text-xl font-semibold focus-outline"
          >
            {title}
          </h3>
          <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
            <PrintPriceStickers copies={stickerCopies} applyMinimum />
            <SyncButton variantId={variantId} title={title} />
          </div>
        </div>
        {box && (
          <p className="flex items-center gap-1.5 text-sm text-ink-2">
            <ArchiveBoxIcon aria-hidden="true" className="h-4 w-4 shrink-0 text-neon-yellow-text" />
            <span>
              Adding to <span className="font-semibold text-ink">{box.name}</span>
            </span>
          </p>
        )}
        {completion ? (
          <p className="text-sm text-ink-2">
            {totalKnown(completion) ? (
              <>
                <span className="font-semibold tabular-nums text-ink">{completion.owned}</span> of{" "}
                <span className="tabular-nums">{completion.total}</span> in your boxes
                {isComplete(completion) ? " · Every card stocked. Radical." : ` · ${completion.total - completion.owned} not stocked`}
              </>
            ) : (
              `${completion.owned} in your boxes`
            )}
          </p>
        ) : (
          <SkeletonBars rows={1} className="w-48" />
        )}
        <ChecklistPriceLine variantId={variantId} title={priceTitle ?? title} hold={hold} noteInHost={noteInHost} />
        {/* Nothing stocked: no strip. A row of empty pockets reads as missing
            glyphs, and the "0 of N" line above already says it. */}
        {!cards ? <SkeletonPips /> : stockedIds.size > 0 && <StockStrip cards={cards} stockedIds={stockedIds} />}
      </div>

      <div className="grid gap-3 lg:grid-cols-2">
        <div role="search" className="flex flex-wrap items-end gap-2">
          <div className="min-w-[12rem] flex-1">
            <Input
              surface="dark"
              type="search"
              label="Search this checklist"
              placeholder="Number, player, team"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape" && query) {
                  e.preventDefault();
                  setQuery("");
                }
              }}
              autoComplete="off"
            />
          </div>
          <label className="block">
            <span className={LABEL}>Sort by</span>
            <select className={`${SELECT} w-full`} value={sort} onChange={(e) => setSort(e.target.value as Sort)}>
              <option value="checklist">Checklist order</option>
              <option value="number">Card number</option>
              <option value="player">Player</option>
              <option value="team">Team</option>
            </select>
          </label>
          <div className="flex basis-full flex-wrap gap-x-4 gap-y-1.5 pb-1">
            <StockFilter value={stock} onChange={setStock} />
          </div>
        </div>

        <div className="space-y-2">
          <div className="flex flex-wrap items-end gap-2">
            <div className="min-w-[12rem] flex-1">
              <Input
                ref={rangeRef}
                surface="dark"
                label={`Add a range to ${boxName}`}
                placeholder="e.g. 1-20, skip 12"
                value={rangeText}
                onChange={(e) => {
                  setRangeText(e.target.value);
                  setSharedPicks(new Set());
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    addRange();
                  }
                  if (e.key === "Escape" && rangeText) {
                    e.preventDefault();
                    setRangeText("");
                  }
                }}
                autoComplete="off"
                spellCheck={false}
                readOnly={held}
                aria-invalid={range?.invalid || undefined}
                aria-describedby={[range?.invalid ? rangeErrorId : rangePreviewId, lockedBy].filter(Boolean).join(" ")}
              />
            </div>
            <NeonButton
              type="button"
              variant="primary"
              disabled={blocked || toAdd.length === 0 || !box || held}
              aria-describedby={lockedBy}
              onClick={addRange}
              className={`${FOCUS} max-sm:min-h-11`}
            >
              {pickFirstLabel(plan) ?? (toAdd.length > 0 ? `Add ${toAdd.length} to ${boxName}` : `Add to ${boxName}`)}
            </NeonButton>
          </div>
          <div className="space-y-2 text-sm text-ink-2">
            {range?.invalid && (
              <p id={rangeErrorId} role="alert" className="text-neon-yellow-text">
                Can&apos;t read that. Try numbers and runs like 1-20, skip 12.
              </p>
            )}
            <div id={rangePreviewId} role="status" className={range && !range.invalid ? "space-y-2" : "sr-only"}>
              {range && !range.invalid && (
                <>
                  <p>
                    {toAdd.length === 0 && rangeCards.length === 0
                      ? "No cards picked yet."
                      : `One each of ${toAdd.length} ${toAdd.length === 1 ? "card" : "cards"} into ${boxName}`}
                    {alreadyHere > 0 && `. ${alreadyHere} already in there get one more`}
                    {range.unknown.length > 0 &&
                      `. Not on this checklist: ${range.unknown.map((u) => (u.startsWith("-") ? `skip ${u.slice(1)}` : u)).join(", ")}`}
                  </p>
                  {blocked && <p className="text-neon-yellow-text">{blockedMessage(plan)}</p>}
                </>
              )}
            </div>
            {range &&
              !range.invalid &&
              range.shared.map((s) => (
                <div
                  key={s.number}
                  role="group"
                  aria-label={`Cards numbered ${s.number}`}
                  className="flex flex-wrap items-center gap-1.5 rounded-md border border-neon-yellow/50 bg-neon-yellow/5 px-2 py-1.5"
                >
                  <span className="text-ink-2">#{s.number} is on {s.cards.length} cards. Which one&apos;s yours?</span>
                  {s.cards.map((c) => {
                    const on = sharedPicks.has(c.id);
                    return (
                      <button
                        key={c.id}
                        type="button"
                        aria-pressed={on}
                        onClick={() =>
                          setSharedPicks((prev) => {
                            const next = new Set(prev);
                            if (on) next.delete(c.id);
                            else next.add(c.id);
                            return next;
                          })
                        }
                        className={`${CHIP} max-sm:min-h-11 ${on ? CHIP_ON : CHIP_OFF}`}
                      >
                        {shortCardName(c)}
                      </button>
                    );
                  })}
                </div>
              ))}
          </div>
        </div>
      </div>

      <p role="status" className={!count ? "sr-only" : "text-xs tabular-nums text-ink-3"}>
        {!count ? (
          "Dealing out the checklist…"
        ) : (
          <>
            <span className="block">{count.base}</span>
            {count.withVariations && (
              <>
                <span className="sr-only">, </span>
                <span className="block">{count.withVariations}</span>
              </>
            )}
          </>
        )}
      </p>
      {!cards || !copies ? (
        <div aria-busy="true" className="space-y-2">
          <SkeletonBars rows={6} />
        </div>
      ) : visible.length === 0 ? (
        <p className="rounded-md border border-dashed border-rule-strong px-3 py-2 text-sm text-ink-3">
          {cards.length === 0
            ? "No cards on this checklist yet."
            : emptyMessage(stock, query)}
        </p>
      ) : (
        <div>
          <QuantityHeader />
          <ul
            data-qty-list=""
            aria-label="Quantities"
            aria-describedby={hinted ? QUICK_ENTRY_HINT_ID : undefined}
            className="space-y-1.5"
          >
            {visible.map((card) => (
              <QuantityRow
                key={card.id}
                card={card}
                copies={byCard.get(card.id) ?? []}
                commonPrice={commonPrice}
                onOpen={(copyId, edit) => actions.open(card, copyId, visible, edit)}
                isSelected={card.id === selectedCardId}
                highlighted={card.id === ringed}
                raiseHeld={raiseHeld}
                groupRef={(el) => {
                  if (el) rowEls.current.set(card.id, el);
                  else rowEls.current.delete(card.id);
                }}
              />
            ))}
          </ul>
        </div>
      )}
    </section>
  );
});

export default InventoryChecklist;

/**
 * NEO-844 — the "Show" chips: All / In stock / Not in stock. NEO-939: `locked`
 * is for a list that only ever holds stocked cards (a wide-pick Add cards
 * run): "In stock" stays on in the unavailable fill, the group and its radios
 * say they are disabled, and neither a click nor an arrow key moves it. The
 * one Tab stop stays, so it can be read.
 */
export function StockFilter({
  value,
  onChange,
  locked = false,
}: {
  value: StockShow;
  onChange: (next: StockShow) => void;
  locked?: boolean;
}) {
  if (!locked) {
    return (
      <ChipGroup
        label="Show"
        value={value}
        options={STOCK_OPTIONS}
        onChange={onChange}
        className="flex flex-wrap gap-1.5"
        chipClass={(on) => `${CHIP} max-sm:min-h-11 ${on ? CHIP_ON : CHIP_OFF}`}
      />
    );
  }
  return (
    <div
      role="radiogroup"
      aria-label="Show"
      aria-disabled="true"
      className="flex flex-wrap gap-1.5"
      onKeyDown={(e) => {
        // Nothing moves, and the page doesn't scroll under a chip that looks pressable to the arrows.
        if (CHIP_KEYS.has(e.key)) e.preventDefault();
      }}
    >
      {STOCK_OPTIONS.map((option) => {
        const on = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={on}
            aria-disabled="true"
            tabIndex={on ? 0 : -1}
            className={`${CHIP} max-sm:min-h-11 cursor-not-allowed ${
              on ? "border-control bg-button-neutral text-ink-2" : "border-field-rule text-ink-2 opacity-50"
            }`}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

/**
 * NEO-370, NEO-844 — whether raising a count on a checklist is held in the
 * target box, and why: the listing gate, or no common price. Moved whole out of
 * the checklist below so the wide-pick panel's sections hold by the same rule.
 */
export function useChecklistHold(variantId: string) {
  const { box } = useQuickEntry();
  const defaultCondition = useDefaultCondition();
  const lock = useListingLock({ homeId: box?.id ?? null, variantId, condition: defaultCondition });
  const prices = useCommonPrices([variantId]);
  /** The checklist's common price: `null` when none is set, `undefined` while it loads. */
  const commonPrice = prices === undefined ? undefined : (prices[variantId] ?? null);
  const priceLoading = commonPrice === undefined;
  /** No common price: no raise, whoever the collector is. A syncing collector's own note leads (condition first, too). */
  const noPrice = commonPrice === null;
  const held = lock.locked || noPrice || priceLoading;
  const showNote = (lock.locked || noPrice) && box !== undefined;
  const gateNoteId = useId();
  const lockedBy = showNote ? gateNoteId : undefined;
  const raiseHeld = !held
    ? undefined
    : priceLoading && !lock.locked
      ? { message: PRICE_LOADING_MESSAGE }
      : {
          noteId: gateNoteId,
          message: raiseHeldMessage(lock.locked ? lock : { needsPrice: true, needsCondition: false }),
        };
  return { box, lock, commonPrice, held, showNote, gateNoteId, lockedBy, raiseHeld };
}

/** The checklist's common price line, and the note that says what holds a raise (`useChecklistHold`). */
export function ChecklistPriceLine({
  variantId,
  title,
  hold,
  noteInHost,
}: {
  variantId: string;
  title: string;
  hold: ReturnType<typeof useChecklistHold>;
  noteInHost?: boolean;
}) {
  const { box, lock, showNote, gateNoteId } = hold;
  return (
    <>
      <CommonPrice variantId={variantId} title={title} describedBy={showNote ? gateNoteId : undefined} />
      {showNote &&
        box &&
        (noteInHost ? (
          // The run bar above says it; the held controls still read it.
          <p id={gateNoteId} className="sr-only">
            {lock.locked ? checklistGateLine(box.name, lock) : NO_COMMON_PRICE_LINE}
          </p>
        ) : (
          <ListingGateNote
            id={gateNoteId}
            label={lock.locked ? gateNoteLabel(lock) : undefined}
            line={lock.locked ? <ChecklistGateText homeName={box.name} missing={lock} /> : NO_COMMON_PRICE_LINE}
          />
        ))}
    </>
  );
}

/** What an empty list says. A search is just "No cards match."; the stock filter alone has its own line. */
function emptyMessage(stock: StockShow, query: string): string {
  if (query) return "No cards match.";
  if (stock === "in") return "Nothing from this checklist is in stock yet.";
  if (stock === "out") return "Every card here is in stock. Stacked.";
  return "No cards match.";
}

/** What a held raise says on its row (NEO-370): what to set before boxing more. */
function raiseHeldMessage(missing: { needsPrice: boolean; needsCondition: boolean }): string {
  if (missing.needsPrice && missing.needsCondition) return "Set a common price and a default condition first to box more.";
  return missing.needsPrice ? "Set a common price first to box more." : "Pick a default condition first to box more.";
}

/**
 * The checklist's stock as a row of sleeves, one per card, in checklist
 * order: lit in the inventory's yellow for a card in any box, an empty
 * pocket for one that is not. Decorative: the "12 of 300 in your boxes"
 * above it is the readable version.
 */
function StockStrip({ cards, stockedIds }: { cards: Card[]; stockedIds: Set<string> }) {
  return (
    <div aria-hidden="true" className="flex flex-wrap gap-1">
      {cards.map((c) => (
        <span
          key={c.id}
          className={`h-3.5 w-2.5 rounded-[2px] border ${
            stockedIds.has(c.id) ? "border-neon-yellow-text bg-neon-yellow" : "border-control bg-transparent"
          }`}
        />
      ))}
    </div>
  );
}
