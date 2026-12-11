import { useState, type KeyboardEvent } from "react";
import { useSearchParams } from "react-router";
import NeonButton from "@/components/modules/NeonButton";
import { RailHeading } from "./bits";
import { USAGE_NO_ADMINS, USAGE_PARAM, useUsage, type UsageStat, type UsageView } from "./usage";
import UsageDailyBars from "./usageDaily/UsageDailyBars";

const HEADING_ID = "cb-usage-heading";

/** The stats' labels, in the order they read. */
const STATS: ReadonlyArray<{ key: keyof UsageView; label: string }> = [
  { key: "users", label: "Users" },
  { key: "collection", label: "Cards in collections" },
  { key: "inventory", label: "Cards in inventory" },
];

/** The two views of "Who to count", in the order they read. */
const WHO: ReadonlyArray<{ excludeAdmins: boolean; label: string }> = [
  { excludeAdmins: false, label: "Everyone" },
  { excludeAdmins: true, label: "Without admins" },
];

/** The tile every stat and every loading placeholder wears; one height, so the block never jumps while it fills. */
const TILE = "shadow-offset min-h-28 min-w-0 rounded-2xl border border-rule bg-raised p-4";

/** When the nightly run counted, in US Central: "Dec 10, 12:00 AM CST". */
function asOf(computedAt: number): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Chicago",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(new Date(computedAt));
}

function Stat({ label, stat }: { label: string; stat: UsageStat }) {
  const plus = stat.partial ? "+" : "";
  const total = stat.total.toLocaleString("en-US");
  const added = stat.new7d.toLocaleString("en-US");
  return (
    <div className={`${TILE} flex flex-col gap-1`}>
      <dt className="text-sm font-semibold text-ink-2 [overflow-wrap:anywhere]">{label}</dt>
      <dd className="text-2xl font-extrabold text-ink [overflow-wrap:anywhere]">
        {stat.partial ? (
          <>
            <span aria-hidden="true">{`${total}${plus}`}</span>
            <span className="sr-only">{`${total} or more`}</span>
          </>
        ) : (
          total
        )}
      </dd>
      <dd className="text-sm text-ink-2 [overflow-wrap:anywhere]">
        {stat.partial ? (
          <>
            <span aria-hidden="true">{`+${added}${plus} in the last 7 days`}</span>
            <span className="sr-only">{`${added} or more added in the last 7 days`}</span>
          </>
        ) : (
          `+${added} in the last 7 days`
        )}
      </dd>
    </div>
  );
}

/**
 * NEO-787 — an admin's usage counts, right below the dashboard's tiles that need
 * action (Out the Door, Needs a Look, In the Hopper): how
 * many users, cards in collections (binders) and cards in inventory (boxes)
 * there are, each with what was added in the last 7 days and, below, a 7-bar chart
 * of the new ones per day (`UsageDailyBars`, only when the row carries them). The numbers are the
 * nightly count (`adminUsage.compute`), so the block says when it was taken.
 *
 * Only a superadmin gets the Everyone / Without admins toggle, a radiogroup
 * (the server sends the second view to nobody else); every other admin sees
 * the Everyone counts. One always-mounted status line says "Counting usage."
 * while loading and which view a pick switched to; a count a bound stopped
 * early ("N+") reads "N or more" to a screen reader. The choice lives in the URL (`?usage=no-admins`, absent means
 * everyone) and is set with `replace`: it is an in-view filter, so Back never
 * steps through it. A param a non-superadmin carries is ignored.
 *
 * Nothing for anyone who is not an admin and in the demo (no provider). While
 * the read settles the three tiles are held in place; before the first
 * nightly run one line says so.
 */
export default function UsageCounts() {
  const usage = useUsage();
  const [params, setParams] = useSearchParams();
  // What the always-mounted status line says after a pick; the loading line wins while the read settles.
  const [picked, setPicked] = useState("");
  if (!usage) return null;

  const snapshot = usage.status === "ready" ? usage.snapshot : null;
  const canExclude = snapshot?.withoutAdmins !== undefined;
  const noAdmins = canExclude && params.get(USAGE_PARAM) === USAGE_NO_ADMINS;
  const view = snapshot ? ((noAdmins ? snapshot.withoutAdmins : snapshot.everyone) ?? snapshot.everyone) : null;

  const pick = (excludeAdmins: boolean) => {
    setPicked(excludeAdmins ? "Showing counts without admins" : "Showing counts for everyone");
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (excludeAdmins) next.set(USAGE_PARAM, USAGE_NO_ADMINS);
        else next.delete(USAGE_PARAM);
        return next;
      },
      { replace: true },
    );
  };

  // The house pill radiogroup (CardPairingModal): arrows move and select, wrapping; focus follows the
  // newly checked radio, found again after the state change commits.
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) return;
    e.preventDefault();
    const step = e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 1;
    const at = noAdmins ? 1 : 0;
    const next = (at + step + WHO.length) % WHO.length;
    pick(WHO[next]!.excludeAdmins);
    const group = e.currentTarget;
    requestAnimationFrame(() => group.querySelector<HTMLElement>('[role="radio"][tabindex="0"]')?.focus());
  };

  return (
    <section aria-labelledby={HEADING_ID} className="min-w-0">
      <RailHeading id={HEADING_ID} {...(snapshot ? { note: `As of ${asOf(snapshot.computedAt)}` } : {})}>
        Usage
      </RailHeading>
      <p role="status" className="sr-only">
        {usage.status === "loading" ? "Counting usage." : picked}
      </p>
      {canExclude && (
        <div role="radiogroup" aria-label="Who to count" onKeyDown={onKeyDown} className="mb-3 flex flex-wrap gap-2">
          {WHO.map(({ excludeAdmins, label }) => {
            const checked = excludeAdmins === noAdmins;
            return (
              <NeonButton
                key={label}
                type="button"
                role="radio"
                aria-checked={checked}
                tabIndex={checked ? 0 : -1}
                variant="secondary"
                outline={!checked}
                onClick={() => pick(excludeAdmins)}
              >
                {label}
              </NeonButton>
            );
          })}
        </div>
      )}
      {usage.status === "loading" && (
        <div aria-hidden="true" className="grid gap-3 sm:grid-cols-3">
          {STATS.map(({ key }) => (
            <div key={key} className={TILE} />
          ))}
        </div>
      )}
      {usage.status === "none" && <p className="text-sm text-ink-2">{"Counts arrive after tonight's run."}</p>}
      {view && (
        <dl className="grid gap-3 sm:grid-cols-3">
          {STATS.map(({ key, label }) => (
            <Stat key={key} label={label} stat={view[key]} />
          ))}
        </dl>
      )}
      {view && snapshot && <UsageDailyBars view={view} days={snapshot.days} />}
    </section>
  );
}
