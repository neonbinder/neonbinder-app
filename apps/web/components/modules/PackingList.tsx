import { useEffect, useId, useRef, useState } from "react";
import { useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { Link, useSearchParams } from "react-router";
import { api } from "@/convex/_generated/api";
import CardFace from "@/app/collection/prototypes/_shared/CardFace";
import { finishForVariant } from "@/app/collection/final/data/finish";
import { cardSubject, setAndVariant } from "@/app/collection/final/data/labels";
import type { Card, CardImage } from "@/app/collection/final/data/types";
import { listedTitle, listedVariant, toListedCard } from "@/app/collection/final/pick/model";
import type { ListedCard } from "@/app/collection/final/pick/types";
import { variantWords } from "@/lib/collection/variant-words";
import { PACKING_ORDER_PARAM, normalisePackingOrder } from "@/lib/shipping/scan-page-link";
import NeonButton from "@/components/modules/NeonButton";
import { Input } from "@/components/primitives/Input";

/**
 * NEO-800 — the buyer's packing list, on the scan page (`/track/<token>`).
 *
 * A buyer who holds the link types the number of an order that is on this
 * envelope and sees its cards: a photo of the copy sold (else the drawn card),
 * who is on it, the set, the number, and how many. No prices. The answer is
 * `publicTracking.packingList`, a read of its own, so a number that matches
 * nothing never turns the tracking page into a not-found.
 *
 * ## The URL
 * Submitting the box pushes `?order=<number>`, so Back steps back to the bare
 * page; a refresh or a pasted link (the seller's QR code, later) opens the same
 * list with the box filled in. The query runs on submit or from the parameter,
 * never per keystroke. A miss of any kind is the one message, which says
 * nothing about whether the order exists.
 *
 * ## What the token does and does not protect
 * The link's token is the credential for the tracking page. The order number
 * is a second input, not a second factor: someone who holds the envelope (or
 * the link printed on it) can still try order numbers, and nothing limits
 * their rate. A future QR-on-envelope ticket needs a real second factor, or a
 * rate-limited path, before it puts the token where a stranger can read it.
 *
 * ## An order's own link (NEO-810)
 * The same sleeves also draw the cards of an order opened by its own token
 * (`order`, from `publicTracking.scanPage`): the list is already in the answer,
 * so there is no box, no second query and no `?order=` to type; the page shows
 * the order's number itself.
 *
 * ## The look
 * The binder's pocket page: each card sits in its own sleeve, the quantity a
 * tab on the sleeve's corner when more than one copy is going.
 */

type PackingAnswer = NonNullable<FunctionReturnType<typeof api.publicTracking.packingList>>;
type Line = PackingAnswer["lines"][number];

const MISS = "We can't find that order number. Check it and try again.";
const BLANK = "Type your order number to see your cards.";
const UNNAMED = "An item from this order";

/** A stand-in `Card` the drawn face can draw, from words alone: no ids, no livery. */
function standIn(parts: {
  season: string;
  setName: string;
  cardNumber: string;
  players: { name: string; nameOnCard?: string }[];
  cardName?: string;
  variant: {
    kind: Card["variant"]["kind"];
    name: string | null;
    insertName: string | null;
    /** NEO-816 — the operator-typed Display Names, when the server sent them. */
    displayName?: string | null;
    insertDisplayName?: string | null;
  };
}): Card {
  const { kind, name, insertName, displayName = null, insertDisplayName = null } = parts.variant;
  const finish = finishForVariant({ kind, name, insertName });
  return {
    id: "packing",
    set: {
      id: "packing",
      name: parts.setName,
      season: parts.season,
      year: Number.parseInt(parts.season, 10) || 0,
      brand: { id: "", name: "" },
      sport: { id: "", name: "" },
    },
    variant: {
      id: "packing",
      kind,
      name,
      insertName,
      displayName,
      insertDisplayName,
      printRun: null,
      order: 0,
      path: { typeId: "", variantId: null, subVariantId: null },
      finish,
    },
    cardNumber: parts.cardNumber,
    players: parts.players.map((p, i) => ({ id: `p${i}`, name: p.name, ...(p.nameOnCard ? { nameOnCard: p.nameOnCard } : {}) })),
    ...(parts.cardName ? { cardName: parts.cardName } : {}),
    teams: [],
    printRun: null,
    unnumberedPrintRun: null,
    features: [],
    cardVariation: null,
    isVariation: false,
    sortOrder: 0,
    finish,
  };
}

/** What one sleeve shows: the face to draw, its words, the buyer's photo. */
interface Sleeve {
  face: Card;
  /** The accessible name of the picture. */
  name: string;
  /** Who is on the card, or what the sale called it. */
  headline: string;
  /** The set and variant; empty when the line says none. */
  set: string;
  /** "#12"; empty when none. */
  number: string;
  photo?: CardImage;
  /** Shown whatever the count: a line with no card words has only its count to say. */
  alwaysCount: boolean;
}

function sleeveOf(line: Line): Sleeve {
  const photo: CardImage | undefined = line.photo ? { front: line.photo } : undefined;
  if (line.card) {
    const face = standIn({
      season: line.card.season,
      setName: line.card.setName,
      cardNumber: line.card.cardNumber,
      players: line.card.players,
      cardName: line.card.cardName,
      variant: variantWords(line.card.variant),
    });
    const headline = cardSubject(face) || `Card #${face.cardNumber}`;
    return {
      face,
      name: `${setAndVariant(face)} #${face.cardNumber} ${headline}`,
      headline,
      set: setAndVariant(face),
      number: face.cardNumber ? `#${face.cardNumber}` : "",
      photo,
      alwaysCount: false,
    };
  }
  const listed: ListedCard | undefined = line.listed ? toListedCard(line.listed, undefined) : undefined;
  const title = listed ? listedTitle(listed) : "";
  if (listed && title) {
    const { word, name } = listedVariant(listed);
    const said = [word, name].filter(Boolean).join(" ");
    const face = standIn({
      season: listed.season ?? "",
      setName: listed.setName ?? "",
      cardNumber: listed.cardNumber ?? "",
      players: listed.players ? [{ name: listed.players }] : [],
      variant: {
        kind: listed.role ?? (said ? "other" : "base"),
        name: said || null,
        insertName: null,
      },
    });
    return { face, name: title, headline: title, set: "", number: "", photo, alwaysCount: false };
  }
  return {
    face: standIn({ season: "", setName: "", cardNumber: "", players: [], variant: { kind: "base", name: null, insertName: null } }),
    name: UNNAMED,
    headline: UNNAMED,
    set: "",
    number: "",
    photo,
    alwaysCount: true,
  };
}

function SleeveItem({ line }: { line: Line }) {
  const sleeve = sleeveOf(line);
  const showCount = line.quantity > 1 || sleeve.alwaysCount;
  return (
    <li className="flex min-w-0 flex-col gap-2">
      <div className="relative rounded-lg border border-panel-rule bg-panel p-2 shadow-offset">
        {/* The words beside it already name the card; the picture is for the eye. */}
        <div aria-hidden="true">
          <CardFace model={sleeve.face} size="fill" label={sleeve.name} photo={sleeve.photo} />
        </div>
        {showCount && (
          <span className="absolute -right-2 -top-2 rounded-md bg-neon-blue px-2 py-0.5 text-sm font-bold tabular-nums text-on-neon-blue">
            <span aria-hidden="true">×{line.quantity}</span>
            <span className="sr-only">Quantity: {line.quantity}</span>
          </span>
        )}
      </div>
      <div className="flex min-w-0 flex-col gap-0.5 text-balance">
        <p className="wrap-anywhere text-sm font-semibold text-ink">{sleeve.headline}</p>
        {sleeve.set && <p className="wrap-anywhere text-sm text-ink-2">{sleeve.set}</p>}
        {sleeve.number && <p className="text-sm text-ink-3">{sleeve.number}</p>}
      </div>
    </li>
  );
}

function cardCount(lines: readonly Line[]): number {
  return lines.reduce((sum, line) => sum + line.quantity, 0);
}

/**
 * The Pick List's `sectionCount` rule (NEO-520): a line with no NB card is
 * never called a card, so an order holding one counts items; otherwise cards.
 */
function countText(lines: readonly Line[]): string {
  const count = cardCount(lines);
  const items = lines.some((line) => !line.card);
  return `${count} ${items ? (count === 1 ? "item" : "items") : count === 1 ? "card" : "cards"}`;
}

/** The buyer's list for one order, from the answer the server sent. `titled: false` leaves the number to the page. */
function List({ answer, titled = true }: { answer: PackingAnswer; titled?: boolean }) {
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        {titled && <h3 className="wrap-anywhere text-lg font-semibold">Order {answer.orderNo}</h3>}
        {answer.more === 0 && (
          <p className="text-sm text-ink-2">{countText(answer.lines)}</p>
        )}
      </div>
      <ul className="grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-3 lg:grid-cols-4">
        {answer.lines.map((line, i) => (
          // A line has no id of its own to show: the order's own order is its key.
          <SleeveItem key={i} line={line} />
        ))}
      </ul>
      {answer.more > 0 && (
        <p className="text-sm text-ink-2">
          {answer.more} more {answer.more === 1 ? "item" : "items"} in this order{" "}
          {answer.more === 1 ? "isn't" : "aren't"} shown here.
        </p>
      )}
      <p>
        <Link
          to="/sign-up"
          className="inline-flex min-h-10 items-center text-sm font-semibold text-neon-green-text underline underline-offset-4 focus-outline"
        >
          Start your own binder
        </Link>
      </p>
    </div>
  );
}

/** An order opened by its own token: its cards, straight from the answer the page already holds. */
export default function PackingList({ token, order }: { token: string; order?: PackingAnswer }) {
  if (order) {
    return (
      <section className="flex flex-col gap-4 rounded-lg border border-panel-rule bg-panel p-4 shadow-offset sm:p-5 lg:col-span-full">
        <h2 className="text-lg font-semibold">What&apos;s in your envelope</h2>
        <List answer={order} titled={false} />
      </section>
    );
  }
  return <PackingLookup token={token} />;
}

function PackingLookup({ token }: { token: string }) {
  const [params, setParams] = useSearchParams();
  const asked = params.get(PACKING_ORDER_PARAM) ?? "";
  const order = normalisePackingOrder(asked);
  const [draft, setDraft] = useState(asked);
  const [seen, setSeen] = useState(asked);
  const [blank, setBlank] = useState(false);
  /** A number over the longest one an order has: the same miss as an unknown one. */
  const [tooLong, setTooLong] = useState(false);
  /** Counts every submit, so a repeat of the same order is still a new event to announce. */
  const [submits, setSubmits] = useState(0);
  /** The summary is cleared for a beat on a repeat hit, so the same words are read again. */
  const [muted, setMuted] = useState(false);
  const unmute = useRef<number | undefined>(undefined);
  const inputId = useId();
  const blankId = useId();
  const missId = useId();

  useEffect(() => () => window.clearTimeout(unmute.current), []);

  // Back, Forward or a pasted link moves the parameter: the box follows it.
  if (asked !== seen) {
    setSeen(asked);
    setDraft(asked);
    setBlank(false);
    setTooLong(false);
  }

  const answer = useQuery(api.publicTracking.packingList, order ? { token, order } : "skip");

  const submit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSubmits((n) => n + 1);
    const next = normalisePackingOrder(draft);
    if (next === null) {
      // Nothing typed is a blank; a number longer than any order has is a miss.
      if (draft.trim().replace(/^#/, "").trim() === "") {
        setBlank(true);
        setTooLong(false);
      } else {
        setTooLong(true);
        setBlank(false);
      }
      return;
    }
    setTooLong(false);
    setDraft(next);
    if (next === order) {
      // The same order again: no history entry. A hit is read out again; a miss
      // re-mounts its alert (keyed on `submits`).
      if (answer) {
        setMuted(true);
        window.clearTimeout(unmute.current);
        unmute.current = window.setTimeout(() => setMuted(false), 150);
      }
      return;
    }
    // A push, not a replace: Back returns to the bare page.
    setParams((prev) => {
      const out = new URLSearchParams(prev);
      out.set(PACKING_ORDER_PARAM, next);
      return out;
    });
  };

  const waiting = order !== null && answer === undefined;
  const missed = tooLong || (order !== null && answer === null);
  const summary =
    answer && !muted
      ? `Order ${answer.orderNo}: ${countText(answer.lines)}${answer.more > 0 ? ", and more not shown" : ""}.`
      : "";
  const describedBy = [blank ? blankId : null, missed ? missId : null].filter(Boolean).join(" ") || undefined;

  return (
    <section className="flex flex-col gap-4 rounded-lg border border-panel-rule bg-panel p-4 shadow-offset sm:p-5 lg:col-span-full">
      <h2 className="text-lg font-semibold">What&apos;s in your envelope</h2>
      <form onSubmit={submit} className="flex max-w-md flex-col gap-1.5">
        <label htmlFor={inputId} className="text-sm font-medium text-ink-2">
          Order number
        </label>
        {/* Stacked on a narrow phone, so the box keeps room to type. */}
        <div className="flex flex-col gap-2 min-[420px]:flex-row">
          <Input
            bare
            type="text"
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value);
              setBlank(false);
            }}
            id={inputId}
            aria-describedby={describedBy}
            aria-invalid={blank || missed || undefined}
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            className="min-w-0 flex-1 px-3 py-2 text-base"
          />
          <NeonButton type="submit" size="3" style={{ height: "auto" }} className="shrink-0 max-[419px]:min-h-11">
            Show my cards
          </NeonButton>
        </div>
        {blank && (
          <p id={blankId} role="alert" className="text-sm text-notice-danger-ink">
            {BLANK}
          </p>
        )}
        {missed && (
          <p key={submits} id={missId} role="alert" className="text-sm text-notice-danger-ink">
            {MISS}
          </p>
        )}
      </form>

      {/* Mounted from the start so what arrives is announced; the list itself is not read out.
          A live region without the status role: the page's own status announcer is the one status. */}
      <p aria-live="polite" className="sr-only">
        {summary}
      </p>
      {waiting && (
        <p className="text-sm text-ink-2" aria-hidden="true">
          Finding your cards…
        </p>
      )}
      {answer && <List answer={answer} />}
    </section>
  );
}
