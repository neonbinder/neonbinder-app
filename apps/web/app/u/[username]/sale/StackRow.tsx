import { Link } from "react-router";
import { XMarkIcon } from "@heroicons/react/20/solid";
import { FeatureBadges } from "@/app/collection/final/inventory/badges";
import { playerNames, setAndVariant, shortCardName } from "@/app/collection/final/data/labels";
import type { FunctionReturnType } from "convex/server";
import type { api } from "@/convex/_generated/api";
import { formatDollars } from "./useSaleStack";

type StackEntry = FunctionReturnType<typeof api.inPersonSales.stack>[number];
export type CardEntry = Extract<StackEntry, { state: "card" }>;
export type ElsewhereEntry = Extract<StackEntry, { state: "elsewhere" }>;

/** What one row of the stack shows. */
export type RowView =
  | { kind: "card"; key: string; entry: CardEntry; quantity: number; cents: number }
  | { kind: "extra"; key: string; cents: number }
  | { kind: "gone"; key: string }
  | { kind: "elsewhere"; key: string; token: string; username: string }
  | { kind: "loading"; key: string };

const NEON = { fontFamily: "'Neon', sans-serif" } as const;
const REMOVE =
  "flex size-11 shrink-0 items-center justify-center rounded-md text-neon-pink-text hover:bg-neon-pink hover:text-on-neon-pink focus-outline";

/** The card's name for the Remove button: set, then "#38 Ken Griffey Jr.". */
export function cardRowName(entry: CardEntry): string {
  return `${setAndVariant(entry.card)} ${shortCardName(entry.card)}`;
}

/**
 * One row of the buyer's stack. A card shows its own photo when the seller has
 * one (never drawn art, never a stock photo), "player #number" in semibold,
 * its set in ink-2, the feature badges and its live whole-dollar price. A
 * price shows the spread price once the buyer has changed the total. A row
 * that is gone or another seller's reads on its own and counts for nothing.
 * Words wrap, never clip.
 */
export default function StackRow({ view, onRemove }: { view: RowView; onRemove: () => void }) {
  if (view.kind === "extra") {
    return (
      <li className="flex items-center gap-3 rounded-lg border border-panel-rule bg-panel py-2 pr-2 pl-4 shadow-offset">
        <p className="min-w-0 flex-1 font-semibold text-ink">Extra {formatDollars(view.cents)}</p>
        <Price cents={view.cents} />
        <RemoveButton name={`Remove Extra ${formatDollars(view.cents)}`} rowKey={view.key} onClick={onRemove} />
      </li>
    );
  }

  if (view.kind === "card") {
    const { card, thumbUrl } = view.entry;
    const players = playerNames(card);
    return (
      <li className="flex items-start gap-3 rounded-lg border border-panel-rule bg-panel py-3 pr-2 pl-3 shadow-offset">
        {thumbUrl && <img src={thumbUrl} alt="" loading="lazy" className="h-20 w-14 shrink-0 rounded object-cover" />}
        <div className="min-w-0 flex-1">
          <p className="font-semibold wrap-anywhere text-ink">
            {players ? `${players} ` : ""}#{card.cardNumber}
            {view.quantity > 1 && <span className="ml-2 text-neon-blue-text">×{view.quantity}</span>}
          </p>
          <p className="text-sm wrap-anywhere text-ink-2">{setAndVariant(card)}</p>
          <div className="mt-1 flex">
            <FeatureBadges card={card} />
          </div>
        </div>
        <Price cents={view.cents} />
        <RemoveButton name={`Remove ${cardRowName(view.entry)}`} rowKey={view.key} onClick={onRemove} />
      </li>
    );
  }

  if (view.kind === "gone") {
    return (
      <li className="flex items-center gap-3 rounded-lg border border-panel-rule bg-panel py-3 pr-2 pl-4 shadow-offset">
        <p className="min-w-0 flex-1 text-ink-2">No longer for sale</p>
        <RemoveButton name="Remove card that is no longer for sale" rowKey={view.key} onClick={onRemove} />
      </li>
    );
  }

  if (view.kind === "elsewhere") {
    return (
      <li className="flex items-center gap-3 rounded-lg border border-panel-rule bg-panel py-3 pr-2 pl-4 shadow-offset">
        <div className="min-w-0 flex-1">
          <p className="text-ink-2">Another seller&apos;s card</p>
          <Link
            to={`/u/${view.username}/sale?sku=${view.token}`}
            className="inline-flex min-h-11 items-center text-sm text-neon-blue-text underline underline-offset-4 focus-outline"
          >
            Go to that seller&apos;s stack
          </Link>
        </div>
        <RemoveButton name="Remove another seller's card" rowKey={view.key} onClick={onRemove} />
      </li>
    );
  }

  return (
    <li className="flex items-center gap-3 rounded-lg border border-panel-rule bg-panel py-3 pr-2 pl-4 shadow-offset">
      <p className="min-w-0 flex-1 text-ink-2">Getting this card…</p>
      <RemoveButton name="Remove card still loading" rowKey={view.key} onClick={onRemove} />
    </li>
  );
}

function Price({ cents }: { cents: number }) {
  return (
    <p className="shrink-0 text-xl tabular-nums text-ink" style={NEON}>
      {formatDollars(cents)}
    </p>
  );
}

/** `rowKey` lets the page find this row's button again to hand the keyboard on after a removal. */
function RemoveButton({ name, rowKey, onClick }: { name: string; rowKey: string; onClick: () => void }) {
  return (
    <button type="button" aria-label={name} data-remove-row={rowKey} onClick={onClick} className={REMOVE}>
      <XMarkIcon aria-hidden="true" className="size-5" />
    </button>
  );
}
