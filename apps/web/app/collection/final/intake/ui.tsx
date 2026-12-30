import { useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import SeenPriceButtons, { seenPrices, useSelectAfterFill } from "../inventory/SalesSeen";
import type { CardPrices } from "../data/store";
import NeonButton from "@/components/modules/NeonButton";
import { Input } from "@/components/primitives/Input";
import CardFace from "../../prototypes/_shared/CardFace";
import {
  getCard,
  getSet,
  inkOn,
  leadPlayer,
  leadTeam,
  playerInitials,
} from "../../prototypes/_shared/data";
import type { Card } from "../../prototypes/_shared/types";
import { CardPhoto } from "@/components/modules/CardPhotoViewer/EditedPhoto";
import {
  DEFAULT_DETAILS,
  SET_LABEL,
  STAGE_LABEL,
  bandOf,
  cardTitle,
  cardsForPicking,
  type Band,
  type Details,
  type IntakeSim,
  type Item,
  type ScanSide,
  type Stage,
} from "./sim";
import type { PhotoEdit } from "@/lib/photo-edit/geometry";
import { priceProblem } from "./realLanes";
import { SerialWarning, useSerialJudge } from "./serialWarning";

/**
 * NEO-369 — the pieces of the demo's Add cards tab (`./AddCardsTab`): scans,
 * badges, counters, the quantity field, the card picker, the prompts, the
 * fix tools and the detail fields.
 *
 * NEO-481 — the per-card price input (`PriceInput`) is shared with the
 * signed-in tab (`./RealAddCardsTab`); `demoScanUrl` is the demo's picture for
 * the card photo viewer.
 */

export const RING = "focus-outline";

/* ------------------------------------------------------------------ */
/* Tiles and drawer                                                    */
/* ------------------------------------------------------------------ */

/**
 * NEO-1073 — "Card 2 of 3" under a tile's title, where several tiles are one
 * card. Hidden from a screen reader: the title already ends with it.
 */
export function TwinLine({ which }: { which: string }) {
  if (!which) return null;
  return (
    <p aria-hidden="true" className="m-0 text-xs font-semibold text-ink-2 tabular-nums">
      {which.replace(", c", "C")}
    </p>
  );
}

/**
 * NEO-1073 — a card drawer's Count and Save row, held at the bottom of its
 * scroller while the scans scroll. It flows with the rest instead where it
 * would take much of the drawer: a short window (400% zoom, a phone on its
 * side), and a narrow one (320px, where a box run's row is a line per control)
 * unless it is also tall. A phone's on-screen keyboard doesn't change either
 * query: it covers the page without resizing it.
 */
export const PINNED_FOOT =
  "-mx-5 border-t border-rule bg-raised px-5 py-3 z-10 -bottom-5 [@media(min-height:30rem)_and_(min-width:24rem)]:sticky [@media(min-height:40rem)]:sticky";

/**
 * While the row is pinned, what is scrolled to above it stops short of it
 * (WCAG 2.4.11): its height goes on the scroller as a custom property, which
 * `intake.css` gives as `scroll-margin-bottom` to everything outside the row.
 * Never the scroller's `scroll-padding`: the row sits inside that, so using its
 * own fields would scroll the drawer.
 */
export function usePinnedFoot() {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const foot = ref.current;
    const scroller = foot?.parentElement;
    if (!foot || !scroller) return;
    foot.setAttribute("data-pinned-foot", "");
    scroller.setAttribute("data-pinned-scroller", "");
    let height = 0;
    const observer = new ResizeObserver(() => {
      const pinned = getComputedStyle(foot).position === "sticky";
      if (pinned) scroller.style.setProperty("--pinned-foot-room", `${foot.offsetHeight + 8}px`);
      else scroller.style.removeProperty("--pinned-foot-room");
      const grew = foot.offsetHeight > height;
      height = foot.offsetHeight;
      // A row that grew may now lie over the control in hand.
      const active = document.activeElement;
      if (grew && pinned && active instanceof HTMLElement && scroller.contains(active) && !foot.contains(active)) {
        active.scrollIntoView?.({ block: "nearest" });
      }
    });
    observer.observe(foot);
    observer.observe(scroller);
    return () => observer.disconnect();
  }, []);
  return ref;
}

/**
 * NEO-1073 — a card search in the drawer: its results open under the field,
 * where the pinned row would hide them. The whole search is scrolled into the
 * room above it as they change, and the highlighted one as the arrows move.
 * The wrapper carries `data-clears-foot`, for the row's margin.
 */
export function useResultsInView(count: number, active: number) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    ref.current?.scrollIntoView?.({ block: "nearest" });
  }, [count]);
  useLayoutEffect(() => {
    const option = ref.current?.querySelector<HTMLElement>('[role="option"][aria-selected="true"]');
    if (!option) return;
    // Into its own list and the drawer, then clear of the row. The room is added
    // here, not as the option's `scroll-margin`: that would count inside the list
    // too, which is shorter than a box run's row, and push the highlight out of it.
    option.scrollIntoView?.({ block: "nearest" });
    const scroller = option.closest<HTMLElement>("[data-pinned-scroller]");
    const room = Number.parseFloat(scroller?.style.getPropertyValue("--pinned-foot-room") ?? "");
    if (!scroller || !room) return;
    const under = option.getBoundingClientRect().bottom - (scroller.getBoundingClientRect().bottom - room);
    if (under > 0) scroller.scrollTop += under;
  }, [active]);
  return ref;
}

/* ------------------------------------------------------------------ */
/* Scan images                                                         */
/* ------------------------------------------------------------------ */

/** A card back: no art exists for backs, so a stats-panel stand-in. */
function CardBack({ number, width }: { number: string; width: string }) {
  return (
    <div
      aria-hidden="true"
      style={{ width, aspectRatio: "2.5 / 3.5" }}
      className="flex flex-col gap-[6%] rounded-[4%] border border-rule-strong bg-sheet p-[8%]"
    >
      <div className="flex items-center justify-between">
        <span className="h-[1.2em] w-[40%] rounded-sm bg-rule-strong" />
        <span className="text-[0.6rem] font-bold text-ink-3">#{number}</span>
      </div>
      {Array.from({ length: 6 }, (_, i) => (
        <span key={i} className="h-[0.5em] rounded-sm bg-rule" style={{ width: `${90 - i * 9}%` }} />
      ))}
      <div className="mt-auto grid grid-cols-4 gap-[4%]">
        {Array.from({ length: 8 }, (_, i) => (
          <span key={i} className="h-[0.6em] rounded-sm bg-rule" />
        ))}
      </div>
    </div>
  );
}

const SIZE_WIDTH = { sm: "5.5rem", md: "7.5rem", lg: "13rem" } as const;

/**
 * One side of a scan as the pipeline sees it. While the side is still being
 * cropped it shows the raw scan (tilted, with bed margin) under a sweep; a
 * failed read is blurred; rotation is applied as the user rotates.
 *
 * NEO-481 — once the collector turns or crops it in the viewer, the side is
 * drawn from the same picture the viewer edited (`demoScanUrl`) with the
 * edit over it (`CardPhoto`'s `shown`), so the crop lands where it was aimed.
 * The demo never makes a new file.
 */
export function ScanImage({
  item,
  side,
  size = "md",
  stage,
  edit,
  hideFileName = false,
}: {
  item: Item;
  side: "front" | "back";
  size?: keyof typeof SIZE_WIDTH;
  stage?: Stage;
  /** NEO-943 — Reading & matching shows the picture alone; the file name stays for a screen reader. */
  hideFileName?: boolean;
  /** NEO-481 — the collector's turn and crop from the viewer, drawn over the scan (demo only). */
  edit?: PhotoEdit;
}) {
  const scan: ScanSide | null = side === "front" ? item.front : item.back;
  const width = SIZE_WIDTH[size];
  const raw = (stage ?? item.stage) === "uploading" || (stage ?? item.stage) === "reading" || scan?.recropping;
  if (!scan) {
    return (
      <div
        style={{ width, aspectRatio: "2.5 / 3.5" }}
        className="grid place-items-center rounded-md border border-dashed border-rule-strong text-center text-xs text-ink-3"
      >
        Waiting for the {side}
      </div>
    );
  }
  const card = item.truth ? getCard(item.truth) : null;
  const label = `${side === "front" ? "Front" : "Back"} scan, ${scan.file}`;
  const face =
    side === "front" && card ? <CardFace card={card} size="fill" /> : <CardBack number={card?.cardNumber ?? "?"} width="100%" />;
  const edited = !raw && edit ? demoScanUrl(item, side) : undefined;
  return (
    <figure className="relative m-0 flex flex-col items-center gap-1">
      <div
        role="img"
        aria-label={label}
        className={`relative overflow-hidden rounded-md ${raw ? "bg-field p-[6%]" : ""}`}
        style={{ width: raw ? `calc(${width} * 1.12)` : width }}
      >
        {edited && edit ? (
          <div aria-hidden="true" className={scan.failed ? "blur-[3px]" : ""}>
            <CardPhoto src={edited} alt="" shown={edit} className="block h-auto w-full" />
          </div>
        ) : (
          <div
            className={`transition-transform duration-500 ease-out motion-reduce:transition-none ${scan.failed ? "blur-[3px]" : ""}`}
            style={{ transform: `rotate(${scan.rotation + (raw ? -4 : 0)}deg)` }}
            aria-hidden="true"
          >
            {face}
          </div>
        )}
        {raw && <span aria-hidden="true" className="intake-sweep pointer-events-none absolute inset-0" />}
      </div>
      <figcaption className={hideFileName ? "sr-only" : "max-w-full truncate text-xs text-ink-3"} title={scan.file}>
        {scan.file}
      </figcaption>
    </figure>
  );
}

/* ------------------------------------------------------------------ */
/* Badges and counters                                                 */
/* ------------------------------------------------------------------ */

const BAND_PILL: Record<Band, { label: string; tone: string }> = {
  matched: { label: "Matched", tone: "bg-wash-green text-neon-green-text" },
  likelyBase: { label: "Likely Base", tone: "bg-notice-info-bg text-notice-info-ink" },
  check: { label: "Check this", tone: "bg-notice-warn-bg text-notice-warn-ink" },
  // Ink on a pink rim: pink text on the pink wash misses 4.5:1 on the drawer's
  // raised surface in dark mode.
  none: { label: "No match", tone: "border border-neon-pink-text bg-wash-pink text-ink" },
};

/**
 * A match's band as a pill, for the demo and the signed-in tab. `percent` is
 * given for a single-checklist pick; a wide pick (NEO-939) leaves it out and
 * shows the label alone. `className` is layout only.
 */
export function BandBadge({
  band,
  percent,
  byUser = false,
  className,
}: {
  band: Band;
  percent?: number;
  byUser?: boolean;
  className?: string;
}) {
  const pill = BAND_PILL[byUser ? "matched" : band];
  const text = byUser ? "You picked" : percent === undefined || band === "none" ? pill.label : `${pill.label} ${percent}%`;
  return (
    <span className={`rounded-xl px-2 py-0.5 text-xs font-semibold ${pill.tone}${className ? ` ${className}` : ""}`}>{text}</span>
  );
}

/** A demo card's badge: the stage it is at, "Saved", or its band. */
export function ItemBadge({ item, wide }: { item: Item; wide: boolean }) {
  if (item.stage !== "review" && item.stage !== "saved") {
    return <StageBadge stage={item.stage} />;
  }
  if (item.stage === "saved") {
    return <span className="rounded-full bg-wash-green px-2 py-0.5 text-xs font-semibold text-neon-green-text">Saved</span>;
  }
  return (
    <BandBadge band={bandOf(item, wide)} percent={wide ? undefined : item.match.confidence} byUser={item.match.byUser} />
  );
}

export function StageBadge({ stage }: { stage: Stage }) {
  return (
    // Wraps in a narrow lane (a capsule on one line, a soft box on two) rather than
    // pushing the tile wider than its column. The words stay whole in the DOM.
    <span className="inline-flex max-w-full items-start gap-1.5 rounded-xl bg-chip px-2 py-0.5 text-xs text-ink-2">
      <span aria-hidden="true" className="intake-dot mt-[0.3125rem] size-1.5 shrink-0 rounded-full bg-neon-blue" />
      <span className="min-w-0 wrap-anywhere">{STAGE_LABEL[stage]}</span>
    </span>
  );
}

/**
 * The always-visible answer to "is it still working?": a count per stage and
 * one sentence. The sentence is the live region; the numbers are not, or a
 * screen reader would hear every tick.
 */
export function StageCounters({ sim, compact = false }: { sim: IntakeSim; compact?: boolean }) {
  const c = sim.counts;
  const cells: { label: string; value: number; tone: string }[] = [
    {
      label: "Reading & matching",
      value: c.by.uploading + c.by.reading + c.by.pairing + c.loose + c.by.matching,
      tone: "text-neon-blue-text",
    },
    { label: "Needs you", value: c.by.review, tone: "text-notice-warn-ink" },
    { label: "Saved", value: c.by.saved, tone: "text-neon-green-text" },
  ];
  const total = Math.max(1, c.total);
  const done = c.by.saved;
  const summary = c.working > 0 || c.arriving
    ? `Working on ${c.working} card${c.working === 1 ? "" : "s"}. ${c.by.review} waiting for you, ${done} saved.`
    : c.by.review > 0
      ? `Everything is read. ${c.by.review} waiting for you, ${done} saved.`
      : `All ${done} saved.`;
  return (
    <div className={compact ? "space-y-1" : "space-y-2"}>
      <dl className="flex flex-wrap gap-x-5 gap-y-1">
        {cells.map((cell) => (
          <div key={cell.label} className="flex items-baseline gap-1.5">
            <dt className="text-xs text-ink-3">{cell.label}</dt>
            <dd className={`m-0 text-lg font-bold tabular-nums ${cell.tone}`}>{cell.value}</dd>
          </div>
        ))}
      </dl>
      <div className="flex h-1.5 overflow-hidden rounded-full bg-chip" aria-hidden="true">
        <span className="bg-neon-green transition-[width] duration-500 motion-reduce:transition-none" style={{ width: `${(done / total) * 100}%` }} />
        <span className="bg-notice-warn-rule transition-[width] duration-500 motion-reduce:transition-none" style={{ width: `${(c.by.review / total) * 100}%` }} />
        <span className="intake-stripes bg-neon-blue transition-[width] duration-500 motion-reduce:transition-none" style={{ width: `${((c.working + c.loose) / total) * 100}%` }} />
      </div>
      <p role="status" aria-live="polite" className="text-sm text-ink-2">
        {summary}
      </p>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Quantity                                                            */
/* ------------------------------------------------------------------ */

/** NEO-1098: a tile's count box, three digits wide. */
export const COMPACT_QTY_BOX = "w-9 px-1 text-center";

/** Marks a quantity field, so Enter can find the next one down the column. */
export const QTY_ATTR = "data-intake-qty";
export const PRICE_ATTR = "data-intake-price";
/** NEO-1073: marks a tile's "Different Cards", so leaving the count for it saves nothing. */
export const SPLIT_ATTR = "data-intake-split";

/**
 * "Had 3 → 4": the count already in this home, and the line's count once
 * saved. Enter saves the card at the number shown (Jason: entering a
 * quantity is one of the three ways a card saves) and `onEnter` moves on to
 * the next card's field. Only digits type here: any other key is left to the
 * tab's shortcuts (`./keys`), so a letter acts on this card instead of
 * landing in the box.
 *
 * NEO-1073 — a tile's count grows as the same card is scanned again. While
 * nothing is typed the new number is selected and said; once something is
 * typed, the tile keeps the scans it had and the number stays.
 */
export function QtyField({
  item,
  sim,
  onEnter,
  describedBy,
  compact = false,
}: {
  item: Item;
  sim: IntakeSim;
  onEnter?: () => void;
  /** NEO-1073: the id of the card's title, so the field is heard with the card it counts. */
  describedBy?: string;
  /** NEO-1098: a tile's: "×" for the word, and a narrow box. The field keeps its name. */
  compact?: boolean;
}) {
  const id = useId();
  const field = useRef<HTMLInputElement>(null);
  const grown = useRef<HTMLSpanElement>(null);
  const drawn = useRef(item.qty);
  const [draft, setDraft] = useState<string | null>(null);
  const shown = draft ?? String(item.qty);
  // A split makes the typed number another tile's: it goes.
  const [split, setSplit] = useState(item.split);
  if (split !== item.split) {
    setSplit(item.split);
    setDraft(null);
  }
  useLayoutEffect(() => {
    if (drawn.current === item.qty) return;
    drawn.current = item.qty;
    if (draft !== null || document.activeElement !== field.current) return;
    // Selected again, or typing 3 over the new 2 would read 23.
    field.current?.select();
    if (grown.current) grown.current.textContent = `Count is now ${item.qty}.`;
  }, [item.qty, draft]);
  const save = (text: string) => {
    const n = Number.parseInt(text, 10);
    sim.actions.releaseScans(item.id);
    if (Number.isFinite(n)) sim.actions.setQty(item.id, n);
    setDraft(null);
  };
  const times = compact && !(item.had > 0);
  return (
    <div className={`flex items-center text-sm ${compact ? "gap-1" : "gap-2"}`}>
      <label htmlFor={id} aria-hidden={times || undefined} className="whitespace-nowrap text-ink-3">
        {item.had > 0 ? `Had ${item.had} →` : times ? "×" : "Qty"}
      </label>
      <Input
        bare
        ref={field}
        id={id}
        {...{ [QTY_ATTR]: item.id }}
        aria-label={times ? "Qty" : undefined}
        inputMode="numeric"
        value={shown}
        disabled={!item.match.cardId}
        onChange={(e) => {
          if (draft === null) sim.actions.keepScans(item.id, (item.scans ?? [item]).map((i) => i.id));
          setDraft(e.target.value.replace(/\D/g, ""));
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            save(shown);
            onEnter?.();
          } else if (e.key === "Escape") {
            sim.actions.releaseScans(item.id);
            setDraft(null);
          } else if (e.key.length === 1 && !/\d/.test(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey) {
            e.preventDefault();
          }
        }}
        // However the field is reached (a click on the card, Enter from the
        // card above, the keys), the number is selected: typing replaces it.
        onFocus={(e) => e.currentTarget.select()}
        onBlur={(e) => {
          if (grown.current) grown.current.textContent = "";
          if (draft === null) return;
          // On to this card's price, or its "Different Cards": keep the number, don't save.
          const to = e.relatedTarget as HTMLElement | null;
          if (to?.getAttribute(PRICE_ATTR) === item.id || to?.getAttribute(SPLIT_ATTR) === item.id) {
            const n = Number.parseInt(draft, 10);
            if (Number.isFinite(n)) sim.actions.holdQty(item.id, n);
            else sim.actions.releaseScans(item.id);
            setDraft(null);
          } else save(draft);
        }}
        className={`${compact ? COMPACT_QTY_BOX : "w-14 px-2 text-right"} rounded-md border border-field-rule bg-field py-1 tabular-nums text-ink max-sm:min-h-11 sm:min-h-8 ${RING}`}
        aria-describedby={describedBy ? `${describedBy} ${id}-hint` : `${id}-hint`}
        aria-keyshortcuts="Enter"
      />
      <span id={`${id}-hint`} className="sr-only">
        Enter saves and moves to the next card.
      </span>
      <span ref={grown} aria-live="polite" className="sr-only" />
    </div>
  );
}

/**
 * NEO-760 (Jason, 2026-12-08) — quick prices beside a box card's price. Each
 * fills a penny less than its label (the $1 button fills 0.99). One whose
 * whole dollar the run's price already reaches is skipped.
 */
const PRICE_SHORTCUTS = [
  { label: "$1", cents: 99, floorCents: 100 },
  { label: "$2", cents: 199, floorCents: 200 },
  { label: "$5", cents: 499, floorCents: 500 },
  { label: "$10", cents: 999, floorCents: 1000 },
] as const;

/** The shortcuts to offer for a run price in cents (null: none yet, so all of them). */
export function priceShortcutsFor(runCents: number | null) {
  return PRICE_SHORTCUTS.filter((s) => runCents === null || runCents < s.floorCents);
}

/**
 * The $10 shortcut needs its container (the tile, or the drawer) to be at least
 * this wide inside its padding, so all four sit on one line, beside the field or
 * under it. Narrower, it is hidden rather than wrapped (about 164px of tile).
 */
const TEN_FITS = "hidden @[9rem]:contents";

/**
 * NEO-481 — the card's own lowest price, beside its count: shared by the demo
 * (`PriceField`) and the signed-in box-run tiles. `p` jumps here (the tab's
 * keys). Enter keeps the price and saves the card; Escape puts back what it
 * showed (and, while there is typing to undo, stops there, so a drawer stays
 * open). Leaving the field with a change keeps the price without saving. Only
 * digits and a point type here: any other key is left to the tab's shortcuts,
 * so a letter acts on this card instead of landing in the box.
 *
 * The caller owns what the text means (`onCommit` and `onEnter` get it raw), so
 * each side parses it its own way. Its name is "Price, <card>": a column of
 * tiles has one per card.
 *
 * `shortcuts` (the signed-in tab, NEO-760): $1, $2, $5 and $10 buttons beside
 * the field, each left out when the run's price reaches it. A press fills the
 * field with the penny-less price, keeps it as leaving the field would (it never
 * saves the card), and returns focus to the field. `$10` shows only where its
 * `@container` ancestor is wide enough.
 *
 * `seen` (NEO-1098): the card's last sold and lowest listed prices, a button
 * each in the same list, captioned. A press is a shortcut's, with the exact amount.
 *
 * `tile` (NEO-1098): a column tile's. "$" for "Price $", no captions (the column
 * has a key), and no wrapper of its own around the message, so the field and its
 * buttons are one flex item of the tile's action row, wrapping there as a unit,
 * with a refusal on a row of its own under them.
 */
export function PriceInput({
  owner,
  cardLabel,
  cents,
  disabled = false,
  shortcuts,
  seen,
  tile = false,
  onCommit,
  onEnter,
}: {
  /** Marks the field (`PRICE_ATTR`), so `p` can find this card's. */
  owner: string;
  /** The tile's name, for the field's own ("Price, #47 Le'Veon Bell"). */
  cardLabel: string;
  /** What the field shows while nobody is typing in it; null shows blank. */
  cents: number | null;
  disabled?: boolean;
  /** NEO-760: offer quick prices; `runCents` is the run's price (null: none yet). */
  shortcuts?: { runCents: number | null };
  /** NEO-1098: what recent sales say about the card; `undefined`: nothing to show. */
  seen?: CardPrices;
  /** NEO-1098: laid out for a column tile (see above). */
  tile?: boolean;
  /** Focus left with a change: keep it, don't save. Only ever handed a price (or a blank). */
  onCommit: (text: string) => void;
  /** Enter: keep it and save the card. Only ever handed a price (or a blank). */
  onEnter: (text: string) => void;
}) {
  const id = useId();
  const field = useRef<HTMLInputElement>(null);
  const filled = useSelectAfterFill(field);
  const [draft, setDraft] = useState<string | null>(null);
  /** What's wrong with the price typed, shown under the field until a price is typed. */
  const [problem, setProblem] = useState<string | null>(null);
  const shown = draft ?? (cents === null ? "" : (cents / 100).toFixed(2));
  // A text that isn't a price stays in the field, with why under it; nothing is kept.
  const settle = (text: string, then: (text: string) => void) => {
    const why = priceProblem(text);
    setProblem(why);
    if (why) return;
    setDraft(null);
    then(text);
  };
  const errorId = `${id}-error`;
  const quick = shortcuts ? priceShortcutsFor(shortcuts.runCents) : [];
  const hasSeen = seenPrices(seen).length > 0;
  // The field shows the price at once (its row follows), then holds focus so Enter saves.
  const fill = (priceCents: number) => {
    const text = (priceCents / 100).toFixed(2);
    setProblem(null);
    setDraft(text);
    onCommit(text);
    filled();
  };
  // A tile's row is one line when it fits, so the room for seen prices is held whether
  // or not they have landed: the line doesn't break anew under the collector's hand.
  // It is a minimum, so wider prices grow it, up to the tile. `100cqw` (the tile's
  // inside), not `100%`: a percentage would not count towards the line's own width.
  // `tile` with no shortcuts (the demo) has its sample prices at once: nothing to hold.
  const tileRoom = !shortcuts ? "" : quick.length > 0 ? "min-w-[min(17rem,100cqw)]" : "min-w-[min(8rem,100cqw)]";
  const line = (
    <>
      <div className={`flex items-center ${tile ? "gap-0.5" : "gap-1"}`}>
        <label htmlFor={id} aria-hidden={tile || undefined} className="whitespace-nowrap text-ink-3">
          {tile ? "$" : "Price $"}
        </label>
        <Input
          bare
          ref={field}
          id={id}
          {...{ [PRICE_ATTR]: owner }}
          aria-label={`Price, ${cardLabel}`}
          inputMode="decimal"
          value={shown}
          disabled={disabled}
          aria-invalid={problem ? true : undefined}
          onChange={(e) => {
            const text = e.target.value.replace(/[^\d.]/g, "");
            setDraft(text);
            if (problem && !priceProblem(text)) setProblem(null);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              settle(shown, onEnter);
            } else if (e.key === "Escape") {
              if (draft !== null) e.stopPropagation();
              setDraft(null);
              setProblem(null);
            } else if (e.key.length === 1 && !/[\d.]/.test(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey) {
              e.preventDefault();
            }
          }}
          onFocus={(e) => e.currentTarget.select()}
          onBlur={() => {
            if (draft !== null) settle(draft, onCommit);
          }}
          className={`${tile ? "w-[3.75rem] px-1" : "w-16 px-2"} rounded-md border bg-field py-1 text-right tabular-nums text-ink max-sm:min-h-11 sm:min-h-8 ${
            problem ? "border-notice-danger-ink" : "border-field-rule"
          } ${RING}`}
          aria-describedby={[problem ? errorId : null, `${id}-hint`].filter(Boolean).join(" ")}
          aria-keyshortcuts="p"
        />
        <span id={`${id}-hint`} className="sr-only">
          Enter keeps the price, saves and moves to the next card.
        </span>
      </div>
      {(quick.length > 0 || hasSeen || (tile && !!shortcuts)) && (
        // The quick prices pack from the left, one even gap apart, and may wrap
        // among themselves. NEO-1098: seen prices arrive late, so beside $
        // buttons the width is held for them (at least 17rem, or the whole
        // row): with ordinary prices the $ buttons don't move when they land. With no
        // $ buttons (the demo; a run price of $10 or more) there is nothing to
        // hold still, and the content sizes it (a tile holds the pair's room
        // then too, for its own line).
        <div
          className={
            tile
              ? `flex max-w-full flex-wrap items-center gap-x-1.5 gap-y-1 ${tileRoom}`
              : quick.length > 0
                ? "flex max-w-96 flex-[1_1_min(17rem,100%)] flex-wrap items-start justify-start gap-x-1.5 gap-y-1"
                : "flex max-w-96 flex-auto flex-wrap items-start justify-start gap-x-1.5 gap-y-1"
          }
        >
          {quick.map((s) => {
            const button = (
              <NeonButton
                key={s.label}
                size="1"
                variant="secondary"
                outline
                disabled={disabled}
                aria-label={`${s.label} quick price, fills ${(s.cents / 100).toFixed(2)}, for ${cardLabel}`}
                className="max-sm:min-h-11 sm:min-h-8"
                onClick={() => fill(s.cents)}
              >
                {s.label}
              </NeonButton>
            );
            return s.label === "$10" ? (
              <span key={s.label} className={TEN_FITS}>
                {button}
              </span>
            ) : (
              button
            );
          })}
          <SeenPriceButtons prices={seen} card={cardLabel} disabled={disabled} captions={!tile} onFill={fill} />
        </div>
      )}
    </>
  );
  const refusal = problem && (
    <span id={errorId} role="alert" className={`text-xs text-notice-danger-ink ${tile ? "basis-full" : "max-w-48"}`}>
      {problem}
    </span>
  );
  if (tile) {
    return (
      <>
        <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-sm">{line}</div>
        {refusal}
      </>
    );
  }
  return (
    <div className="flex flex-col gap-0.5 text-sm">
      {/* Top-aligned: a seen price's caption hangs below the line its button shares. */}
      <div className="flex flex-wrap items-start gap-1">{line}</div>
      {refusal}
    </div>
  );
}

/**
 * The demo's price field (Jason, 2026-10-28): it starts at the run's default,
 * and Enter keeps the price, saves the card and moves on, the way Enter in the
 * quantity does.
 */
export function PriceField({
  item,
  defaults,
  onKeep,
  onEnter,
  which = "",
  seen,
  tile = false,
}: {
  item: Item;
  defaults: Details;
  /** Keep what the field holds, without saving. */
  onKeep: (cents: number | null) => void;
  onEnter?: (priceCents: number | null) => void;
  /** NEO-1073: ", scan 2 of 2" where several tiles are this card. */
  which?: string;
  /** NEO-1098: the card's seen prices (samples here). */
  seen?: CardPrices;
  /** NEO-1098: laid out for a column tile (`PriceInput`). */
  tile?: boolean;
}) {
  // PriceInput hands over only a price or a blank (`priceProblem`).
  const parse = (text: string): number | null => (text ? Math.round(Number(text) * 100) : null);
  return (
    <PriceInput
      owner={item.id}
      cardLabel={`${cardTitle(item.match.cardId)}${which}`}
      cents={effectiveDetails(item, defaults).priceCents}
      disabled={!item.match.cardId}
      seen={seen}
      tile={tile}
      onCommit={(text) => onKeep(parse(text))}
      onEnter={(text) => onEnter?.(parse(text))}
    />
  );
}

/* ------------------------------------------------------------------ */
/* The card photo viewer's demo picture                                */
/* ------------------------------------------------------------------ */

const XML_ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" };
const xml = (text: string) => text.replace(/[&<>"']/g, (c) => XML_ESCAPES[c]);

/** Cuts `text` to what fits in `width` px at `size` px (a rough bold-sans measure), with an ellipsis. */
function fitText(text: string, width: number, size: number): string {
  const max = Math.floor(width / (size * 0.58));
  return text.length <= max ? text : `${text.slice(0, Math.max(1, max - 1))}…`;
}

const SVG_FONT = 'font-family="Lexend, system-ui, sans-serif"';
const GOLD_STOPS = ["#8a6a1c", "#f5d77a", "#b8902c", "#fff1b8", "#9c7a23"];

/**
 * The front `CardFace` draws, as an SVG 500 x 700 (one container-query unit
 * of the face is 5 px here): the livery frame, the pinstriped photo window
 * with its key light and top scrim, the set and the number badge, the big
 * initials, the print-run stamp and RC tag, and the slanted nameplate. Keep
 * in step with `../../prototypes/_shared/CardFace` (the refractor and foil
 * sheens are left out: they are light on top of the print, not the print).
 */
function demoFrontSvg(card: Card): string {
  const set = getSet(card.setId);
  const player = leadPlayer(card);
  const team = leadTeam(card);
  const primary = team.primary;
  const secondary = team.secondary;
  const bandInk = inkOn(secondary);
  const initialsInk = inkOn(primary);
  const { kind, tint } = card.finish;
  const frame =
    kind === "gold" || kind === "superfractor"
      ? "url(#frame)"
      : kind === "refractor" && tint
        ? tint
        : primary;
  const frameStops =
    kind === "gold" || kind === "superfractor"
      ? GOLD_STOPS
      : kind === "foil" && tint
        ? [tint, "#ffffff", tint, "#ffffff", tint]
        : null;
  // The inner card: 3.5 units in from the frame; the nameplate overlaps the window by 5.
  const inner = { x: 17.5, y: 17.5, w: 465, h: 665 };
  const plateTop = 541;
  const windowBottom = 566;
  const number = `#${card.cardNumber}`;
  const badgeW = number.length * 40 * 0.62 + 24;
  const stamp = card.printRun === null ? null : card.printRun === 1 ? "1/1" : `/${card.printRun}`;
  const stampW = stamp ? stamp.length * 37.5 * 0.62 + 22 : 0;
  const extra = [team.name, card.variation, card.variantPath.type !== "Base" ? card.variantPath.name : null]
    .filter(Boolean)
    .join(", ");
  const defs = `<defs>
<clipPath id="inner"><rect x="${inner.x}" y="${inner.y}" width="${inner.w}" height="${inner.h}" rx="15"/></clipPath>
<pattern id="stripes" width="45" height="45" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="35" height="45" fill="${xml(primary)}"/><rect x="35" width="10" height="45" fill="${xml(secondary)}"/></pattern>
<radialGradient id="key" cx="50%" cy="32%" r="62%"><stop offset="0" stop-color="#ffffff" stop-opacity="0.22"/><stop offset="1" stop-color="#ffffff" stop-opacity="0"/></radialGradient>
<linearGradient id="scrim" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#000000" stop-opacity="0.6"/><stop offset="1" stop-color="#000000" stop-opacity="0"/></linearGradient>
${frameStops ? `<linearGradient id="frame" x1="0" y1="0" x2="1" y2="1">${frameStops.map((c, i) => `<stop offset="${[0, 0.28, 0.52, 0.74, 1][i]}" stop-color="${xml(c)}"/>`).join("")}</linearGradient>` : ""}
</defs>`;
  const frameFill = frameStops ? "url(#frame)" : xml(frame);
  return `${defs}
<rect width="500" height="700" rx="25" fill="${frameFill}"/>
<g clip-path="url(#inner)">
<rect x="${inner.x}" y="${inner.y}" width="${inner.w}" height="${inner.h}" fill="#0b0f1a"/>
<rect x="${inner.x}" y="${inner.y}" width="${inner.w}" height="${windowBottom - inner.y}" fill="url(#stripes)"/>
<rect x="${inner.x}" y="${inner.y}" width="${inner.w}" height="${windowBottom - inner.y}" fill="url(#key)"/>
<rect x="${inner.x}" y="${inner.y}" width="${inner.w}" height="110" fill="url(#scrim)"/>
<text x="42.5" y="72" ${SVG_FONT} font-size="32.5" font-weight="700" fill="#ffffff">${xml(fitText(`${set.season} ${set.name}`, 462.5 - badgeW - 52, 32.5))}</text>
<rect x="${462.5 - badgeW}" y="35" width="${badgeW}" height="54" rx="10" fill="#000000" fill-opacity="0.72"/>
<text x="${462.5 - badgeW / 2}" y="74" text-anchor="middle" ${SVG_FONT} font-size="40" font-weight="700" fill="#ffffff">${xml(number)}</text>
<text x="250" y="${inner.y + (windowBottom - inner.y) / 2 + 60}" text-anchor="middle" ${SVG_FONT} font-size="170" font-weight="700" letter-spacing="-6.8" fill="${initialsInk}" fill-opacity="0.92">${xml(playerInitials(player))}</text>
${card.features.includes("RC") ? `<rect x="37.5" y="${windowBottom - 20 - 46}" width="68" height="46" rx="7.5" fill="#ffffff" stroke="#E0242B" stroke-width="3.5"/><text x="71.5" y="${windowBottom - 20 - 12}" text-anchor="middle" ${SVG_FONT} font-size="32.5" font-weight="700" fill="#000000">RC</text>` : ""}
${stamp ? `<rect x="${462.5 - stampW}" y="${windowBottom - 20 - 52}" width="${stampW}" height="52" rx="7.5" fill="${card.printRun === 1 ? "#7f1d1d" : "#000000"}" fill-opacity="${card.printRun === 1 ? 1 : 0.78}" stroke="#F5D77A" stroke-width="3.5"/><text x="${462.5 - stampW / 2}" y="${windowBottom - 20 - 14}" text-anchor="middle" ${SVG_FONT} font-size="37.5" font-weight="700" fill="#F5D77A">${xml(stamp)}</text>` : ""}
<polygon points="${inner.x},${plateTop + 37} ${inner.x + inner.w},${plateTop} ${inner.x + inner.w},${inner.y + inner.h} ${inner.x},${inner.y + inner.h}" fill="${xml(secondary)}"/>
<text x="42.5" y="616" ${SVG_FONT} font-size="45" font-weight="700" fill="${bandInk}">${xml(fitText(player.name, 415, 45))}</text>
<text x="42.5" y="656" ${SVG_FONT} font-size="31" fill="${bandInk}">${xml(fitText(extra, 415, 31))}</text>
</g>`;
}

/** The back `CardBack` draws (a stats panel), as an SVG 500 x 700. */
function demoBackSvg(number: string): string {
  const lines = Array.from(
    { length: 6 },
    (_, i) => `<rect x="40" y="${130 + i * 46}" width="${420 * (0.9 - i * 0.09)}" height="18" rx="4" fill="#cbd5e1"/>`,
  ).join("");
  const grid = Array.from(
    { length: 8 },
    (_, i) => `<rect x="${40 + (i % 4) * 107}" y="${560 + Math.floor(i / 4) * 52}" width="95" height="30" rx="4" fill="#cbd5e1"/>`,
  ).join("");
  return `<rect x="1" y="1" width="498" height="698" rx="20" fill="#f1f5f9" stroke="#94a3b8" stroke-width="2"/>
<rect x="40" y="40" width="168" height="44" rx="6" fill="#94a3b8"/>
<text x="460" y="74" text-anchor="end" ${SVG_FONT} font-size="30" font-weight="700" fill="#475569">#${xml(number)}</text>
${lines}${grid}`;
}

/**
 * NEO-481 — a demo scan as a picture the card photo viewer can draw on (an
 * SVG, 500 x 700 like a card): the demo has no scanned files, only drawn
 * faces. It is the face the tile draws (`CardFace`, `CardBack`), and an
 * edited tile is drawn from it too, so a crop lands where it was aimed.
 * Undefined while that side hasn't been scanned.
 */
export function demoScanUrl(item: Item, side: "front" | "back"): string | undefined {
  const scan = side === "front" ? item.front : item.back;
  if (!scan) return undefined;
  const card = item.truth ? getCard(item.truth) : null;
  const body = side === "front" && card ? demoFrontSvg(card) : demoBackSvg(card?.cardNumber ?? "?");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="500" height="700" viewBox="0 0 500 700">${body}</svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

/* ------------------------------------------------------------------ */
/* Card picking                                                        */
/* ------------------------------------------------------------------ */

/** Search the set and pick the card by hand. */
export function CardPicker({ item, sim, onDone }: { item: Item; sim: IntakeSim; onDone?: () => void }) {
  const id = useId();
  const [q, setQ] = useState(item.read.number ? item.read.number : "");
  const all = useMemo(() => cardsForPicking(), []);
  const hits = useMemo(() => {
    const needle = q.trim().toLowerCase().replace(/^#/, "");
    const list = item.match.candidates.length && !needle ? item.match.candidates.map(getCard) : all;
    return list
      .filter((c) => !needle || c.cardNumber.toLowerCase() === needle || cardTitle(c.id).toLowerCase().includes(needle))
      .slice(0, 8);
  }, [q, all, item.match.candidates]);
  const [active, setActive] = useState(0);
  const results = useResultsInView(hits.length, active);
  const pick = (cardId: string) => {
    sim.actions.pick(item.id, cardId);
    onDone?.();
  };
  return (
    <div ref={results} data-clears-foot className="space-y-2">
      <label htmlFor={id} className="block text-xs font-semibold text-ink-2">
        Find the card in {SET_LABEL}
      </label>
      <Input bare
        id={id}
        role="combobox"
        aria-expanded="true"
        aria-controls={`${id}-list`}
        aria-activedescendant={hits[active] ? `${id}-${hits[active].id}` : undefined}
        autoFocus
        value={q}
        placeholder="Number or player"
        onChange={(e) => {
          setQ(e.target.value);
          setActive(0);
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setActive((a) => Math.min(hits.length - 1, a + 1));
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setActive((a) => Math.max(0, a - 1));
          } else if (e.key === "Enter" && hits[active]) {
            e.preventDefault();
            pick(hits[active].id);
          } else if (e.key === "Escape") {
            onDone?.();
          }
        }}
        className={`w-full rounded-md border border-field-rule bg-field px-2 py-1.5 text-sm text-ink ${RING}`}
      />
      <ul id={`${id}-list`} role="listbox" aria-label="Cards" className="m-0 max-h-56 list-none space-y-0.5 overflow-auto p-0">
        {hits.map((c, n) => (
          <li
            key={c.id}
            id={`${id}-${c.id}`}
            role="option"
            aria-selected={n === active}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => pick(c.id)}
            className={`flex cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-sm ${
              n === active ? "bg-pick-blue text-pick-blue-ink" : "text-ink-2 hover:bg-list-hover"
            }`}
          >
            <CardFace card={c} size="sm" className="!w-8" />
            {cardTitle(c.id)}
          </li>
        ))}
        {hits.length === 0 && <li className="px-2 py-1 text-sm text-ink-3">Nothing in this set matches.</li>}
      </ul>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Why it needs you                                                    */
/* ------------------------------------------------------------------ */

/**
 * The one line that says what the human is for on this card, plus the
 * one-click answers to it. Every automated decision here is "correct but
 * fixable": the suggestion is offered, never applied.
 */
export function NeedsYou({ item, sim, onPick }: { item: Item; sim: IntakeSim; onPick?: () => void }) {
  if (item.stage !== "review") return null;
  const parts: ReactNode[] = [];
  if (item.front.failed) {
    parts.push(
      <Prompt key="failed" text={item.match.reason ?? "Couldn't read this scan."}>
        <NeonButton size="1" variant="secondary" onClick={() => sim.actions.retry(item.id)}>Retry read</NeonButton>
        <NeonButton size="1" variant="negative" outline onClick={() => sim.actions.reject(item.id, "front")}>Reject front</NeonButton>
      </Prompt>,
    );
    return <div className="space-y-2">{parts}</div>;
  }
  if (item.match.suggestion) {
    parts.push(
      <Prompt key="suggest" text={item.match.reason ?? "This may be a different variant."}>
        <NeonButton size="1" variant="secondary" onClick={() => sim.actions.suggestion(item.id, true)}>
          Use {cardTitle(item.match.suggestion).replace(/^#\S+ /, "")}
        </NeonButton>
        <NeonButton size="1" variant="secondary" outline onClick={() => sim.actions.suggestion(item.id, false)}>Keep as is</NeonButton>
      </Prompt>,
    );
  } else if (item.match.candidates.length > 1) {
    parts.push(
      <Prompt key="cands" text={item.match.reason ?? "More than one card fits."}>
        {item.match.candidates.map((c) => (
          <NeonButton key={c} size="1" variant="secondary" outline onClick={() => sim.actions.pick(item.id, c)}>
            {cardTitle(c)}
          </NeonButton>
        ))}
      </Prompt>,
    );
  } else if (!item.match.cardId) {
    parts.push(
      <Prompt key="none" text={item.match.reason ?? "No card matched."}>
        <NeonButton size="1" variant="secondary" onClick={onPick}>Find it</NeonButton>
        <NeonButton size="1" variant="tertiary" outline onClick={() => sim.actions.notInSet(item.id)}>Not in the catalog: request it</NeonButton>
      </Prompt>,
    );
  } else if (item.match.reason && !item.match.byUser) {
    parts.push(<Prompt key="reason" text={item.match.reason} />);
  }
  if (item.setGuess) {
    parts.push(
      <Prompt key="set" text={`Set found from the photo: ${item.setGuess}.`}>
        <NeonButton size="1" variant="secondary" outline onClick={sim.actions.pinSet}>All of these are {item.setGuess}</NeonButton>
      </Prompt>,
    );
  }
  return parts.length ? <div className="space-y-2">{parts}</div> : null;
}

function Prompt({ text, children }: { text: string; children?: ReactNode }) {
  return (
    <div className="rounded-md border border-notice-warn-rule bg-notice-warn-bg px-3 py-2">
      <p className="m-0 text-sm text-notice-warn-ink">{text}</p>
      {children && <div className="mt-2 flex flex-wrap gap-2">{children}</div>}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Fix-up tools                                                        */
/* ------------------------------------------------------------------ */

export const FIX_TOOLS = [
  { key: "r", label: "Rotate front", run: (s: IntakeSim, i: Item) => s.actions.rotate(i.id, "front") },
  { key: "R", label: "Rotate back", run: (s: IntakeSim, i: Item) => s.actions.rotate(i.id, "back") },
  { key: "c", label: "Re-crop front", run: (s: IntakeSim, i: Item) => s.actions.recrop(i.id, "front") },
  { key: "C", label: "Re-crop back", run: (s: IntakeSim, i: Item) => s.actions.recrop(i.id, "back") },
  { key: "s", label: "Swap sides", run: (s: IntakeSim, i: Item) => s.actions.swap(i.id) },
  { key: "x", label: "Reject front", run: (s: IntakeSim, i: Item) => s.actions.reject(i.id, "front") },
  { key: "X", label: "Reject back", run: (s: IntakeSim, i: Item) => s.actions.reject(i.id, "back") },
  { key: "u", label: "Unpair", run: (s: IntakeSim, i: Item) => s.actions.unpair(i.id) },
  { key: "d", label: "Reject card", run: (s: IntakeSim, i: Item) => s.actions.drop(i.id) },
] as const;

export function FixTools({
  item,
  sim,
  showKeys = false,
  part,
  scan,
  onRun,
}: {
  item: Item;
  sim: IntakeSim;
  showKeys?: boolean;
  /** NEO-1073: on a tile of several scans, one scan's tools, or the tool that takes the whole card. */
  part?: "scan" | "card";
  /** Which scan these act on ("scan 2 of 3"); part of each button's name. */
  scan?: string;
  /** Called before a tool runs. */
  onRun?: (key: string) => void;
}) {
  const tools = part ? FIX_TOOLS.filter((t) => (t.key === "d") === (part === "card")) : FIX_TOOLS;
  const run = (t: (typeof FIX_TOOLS)[number]) => {
    onRun?.(t.key);
    t.run(sim, item);
  };
  return (
    <div
      role="group"
      aria-label={scan ? `Fix ${scan}` : part === "card" ? "Fix this card" : "Fix this scan"}
      className="flex flex-wrap gap-1.5"
    >
      {tools.map((t) =>
        t.key === "d" ? (
          // Taking the whole card out is the destructive one: pink, like every
          // other remove (Jason, 2026-10-28: "a reject card button").
          <NeonButton
            key={t.key}
            size="1"
            variant="negative"
            outline
            onClick={() => run(t)}
            aria-keyshortcuts={showKeys ? t.key : undefined}
            className="min-h-11 sm:min-h-8"
          >
            {showKeys && <kbd className="mr-1 font-mono">{t.key}</kbd>}
            {t.label}
          </NeonButton>
        ) : (
          <button
            key={t.key}
            type="button"
            onClick={() => run(t)}
            aria-label={scan ? `${t.label}, ${scan}` : undefined}
            aria-keyshortcuts={showKeys ? (t.key === t.key.toUpperCase() ? `Shift+${t.key}` : t.key) : undefined}
            className={`min-h-11 rounded-md border border-rule bg-button-neutral px-2 py-1 text-xs text-ink-2 hover:bg-button-neutral-hover sm:min-h-8 ${RING}`}
          >
            {showKeys && <kbd className="mr-1 font-mono">{t.key}</kbd>}
            {t.label}
          </button>
        ),
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Details                                                             */
/* ------------------------------------------------------------------ */

const CONDITIONS = ["Mint", "Near Mint", "Excellent", "Very Good", "Good", "Poor"];

export function effectiveDetails(item: Item, defaults: Details): Details {
  return {
    ...defaults,
    ...item.details,
    grading: item.details.grading ?? defaults.grading,
    // NEO-975: a blanked price is no price of the card's own, so the Default Price for Run stands, as on the signed-in screen.
    priceCents: item.details.priceCents ?? defaults.priceCents,
  };
}

/**
 * Every intake field (Jason: "all of it at intake"). Used twice: once for the
 * run's defaults, and per card to override them.
 */
export function DetailsFields({
  value,
  onChange,
  kind,
  dense = false,
  runDefaults = false,
}: {
  value: Details;
  onChange: (patch: Partial<Details>) => void;
  kind: "binder" | "box";
  dense?: boolean;
  /** NEO-1098: these are the run's Defaults, not one card's: the price is named for the run. */
  runDefaults?: boolean;
}) {
  const id = useId();
  const field = `rounded-md border border-field-rule bg-field px-2 py-1 text-sm text-ink ${RING}`;
  const grid = dense ? "grid grid-cols-2 gap-2" : "grid gap-3 sm:grid-cols-3";
  const g = value.grading;
  const judge = useSerialJudge();
  const odd = judge.warning("serial", value.serial);
  return (
    <div className={grid}>
      <label className="flex flex-col gap-1 text-xs text-ink-3">
        Condition
        <select className={field} value={value.condition} onChange={(e) => onChange({ condition: e.target.value })}>
          {CONDITIONS.map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
      </label>
      <label className="flex flex-col gap-1 text-xs text-ink-3">
        Graded by
        <select
          className={field}
          value={g?.grader ?? ""}
          onChange={(e) => onChange({ grading: e.target.value ? { grader: e.target.value, grade: g?.grade ?? "", cert: g?.cert ?? "" } : null })}
        >
          <option value="">Raw</option>
          {["PSA", "BGS", "SGC", "CGC", "TAG"].map((x) => (
            <option key={x}>{x}</option>
          ))}
        </select>
      </label>
      {g && (
        <>
          <label className="flex flex-col gap-1 text-xs text-ink-3">
            Grade
            <Input bare className={field} value={g.grade} onChange={(e) => onChange({ grading: { ...g, grade: e.target.value } })} />
          </label>
          <label className="flex flex-col gap-1 text-xs text-ink-3">
            Cert #
            <Input bare className={field} value={g.cert} onChange={(e) => onChange({ grading: { ...g, cert: e.target.value } })} />
          </label>
        </>
      )}
      <div className="flex flex-col gap-1">
        <label className="flex flex-col gap-1 text-xs text-ink-3">
          Serial #
          <Input
            bare
            className={field}
            placeholder="23/50"
            value={value.serial}
            aria-describedby={odd ? `${id}-odd` : undefined}
            onFocus={() => judge.arrive("serial", value.serial)}
            onBlur={() => judge.leave()}
            onChange={(e) => {
              judge.change("serial", e.target.value);
              onChange({ serial: e.target.value });
            }}
          />
        </label>
        <SerialWarning id={`${id}-odd`} text={odd} />
      </div>
      <label className="flex flex-col gap-1 text-xs text-ink-3">
        Cost
        <Input bare
          className={field}
          inputMode="decimal"
          placeholder="$0.00"
          value={value.costCents === null ? "" : (value.costCents / 100).toFixed(2)}
          onChange={(e) => onChange({ costCents: e.target.value ? Math.round(Number(e.target.value) * 100) : null })}
        />
      </label>
      {kind === "box" && (
        // The help sits outside the label: inside it, it was read twice (name and description).
        <div className="flex flex-col gap-1 text-xs text-ink-3">
          <label className="flex flex-col gap-1">
            {runDefaults ? "Default Price for Run" : "Min price"}
            <Input bare
              className={field}
              inputMode="decimal"
              value={value.priceCents === null ? "" : (value.priceCents / 100).toFixed(2)}
              onChange={(e) => onChange({ priceCents: e.target.value ? Math.round(Number(e.target.value) * 100) : null })}
              aria-describedby={`${id}-price`}
            />
          </label>
          <span id={`${id}-price`}>{runDefaults ? "Leave it blank to use the common price." : "Defaults to your common price"}</span>
        </div>
      )}
      <label className="flex flex-col gap-1 text-xs text-ink-3">
        Location
        <Input bare className={field} placeholder="Row 2" value={value.location} onChange={(e) => onChange({ location: e.target.value })} />
      </label>
      <label className={`flex flex-col gap-1 text-xs text-ink-3 ${dense ? "col-span-2" : "sm:col-span-3"}`}>
        Notes
        <Input bare className={field} value={value.notes} onChange={(e) => onChange({ notes: e.target.value })} />
      </label>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Setup pieces                                                        */
/* ------------------------------------------------------------------ */

export interface Setup {
  /** The binder or box every card starts in; each card can move. */
  homeId: string;
  defaults: Details;
}

export function initialSetup(homeId: string): Setup {
  // NEO-1098: no Default Price for Run until one is typed; a card with none sells at its checklist's common price.
  return { homeId, defaults: { ...DEFAULT_DETAILS, priceCents: null } };
}

/** A home the cards can go to: one of the side's binders or boxes. */
export interface HomeOption {
  id: string;
  name: string;
}

export function HomeSelect({
  value,
  homes,
  onChange,
  label = "Put them in",
  placeholder,
  groups,
}: {
  value: string;
  homes: HomeOption[];
  onChange: (homeId: string) => void;
  label?: string;
  /** What shows while `value` is "" (nothing picked); it can't be picked back. */
  placeholder?: string;
  /** NEO-931: the homes under their headings (binders, boxes) in place of the flat `homes` list; an empty one is left out. */
  groups?: { label: string; homes: HomeOption[] }[];
}) {
  const id = useId();
  const options = (list: HomeOption[]) =>
    list.map((h) => (
      <option key={h.id} value={h.id}>
        {h.name}
      </option>
    ));
  return (
    // Never wider than its row: a select is as wide as its longest option, and a home's name can run to 60 characters.
    <div className="flex min-w-0 max-w-full flex-col gap-1">
      <label htmlFor={id} className="text-xs font-semibold text-ink-2">
        {label}
      </label>
      <select
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        // NEO-931: a picker that starts on a placeholder has to be answered.
        aria-required={placeholder ? true : undefined}
        className={`min-h-10 w-full min-w-0 max-sm:min-h-11 rounded-md border border-field-rule bg-field px-2 py-1.5 text-sm text-ink ${RING}`}
      >
        {placeholder && (
          <option value="" disabled>
            {placeholder}
          </option>
        )}
        {groups
          ? groups
              .filter((g) => g.homes.length > 0)
              .map((g) => (
                <optgroup key={g.label} label={g.label}>
                  {options(g.homes)}
                </optgroup>
              ))
          : options(homes)}
      </select>
    </div>
  );
}

/** The drop target plus the other two ways in: phone camera and scanner. */
export function AddSources({ sim, compact = false }: { sim: IntakeSim; compact?: boolean }) {
  const [code] = useState("K7-4QX");
  return (
    <div className={`grid gap-3 ${compact ? "" : "md:grid-cols-[2fr_1fr]"}`}>
      <button
        type="button"
        onClick={sim.actions.addMore}
        className={`rounded-lg border-2 border-dashed border-rule-strong px-4 py-5 text-center text-sm text-ink-2 hover:bg-hover ${RING}`}
      >
        <span className="block font-semibold text-ink">Drop more photos or a zip</span>
        <span className="text-xs text-ink-3">Demo: click to add 12 more scans. Phones open the camera here.</span>
      </button>
      <div className="rounded-lg border border-rule px-4 py-3 text-sm">
        <p className="m-0 font-semibold text-ink">Scanner</p>
        <p className="m-0 text-xs text-ink-3">
          Run <code className="text-ink-2">neonbinder-scan</code> and enter <span className="font-mono font-bold text-neon-blue-text">{code}</span>. Cards
          arrive one at a time, already paired.
        </p>
        <p className="m-0 mt-1 flex items-center gap-1.5 text-xs text-neon-green-text">
          <span aria-hidden="true" className="intake-dot size-1.5 rounded-full bg-neon-green" /> Connected · fujitsu fi-8170
        </p>
      </div>
    </div>
  );
}
