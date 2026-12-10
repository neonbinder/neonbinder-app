import { useSearchParams } from "react-router";
import NeonButton from "@/components/modules/NeonButton";
import { RailHeading } from "./bits";
import { USAGE_NO_ADMINS, USAGE_PARAM, useUsage, type UsageStat, type UsageView } from "./usage";

const HEADING_ID = "cb-usage-heading";

/** The stats' labels, in the order they read. */
const STATS: ReadonlyArray<{ key: keyof UsageView; label: string }> = [
  { key: "users", label: "Users" },
  { key: "collection", label: "Cards in collections" },
  { key: "inventory", label: "Cards in inventory" },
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
  return (
    <div className={`${TILE} flex flex-col gap-1`}>
      <dt className="text-sm font-semibold text-ink-2 [overflow-wrap:anywhere]">{label}</dt>
      <dd className="text-2xl font-extrabold text-ink [overflow-wrap:anywhere]">{`${stat.total.toLocaleString("en-US")}${plus}`}</dd>
      <dd className="text-sm text-ink-2 [overflow-wrap:anywhere]">{`+${stat.new7d.toLocaleString("en-US")}${plus} in the last 7 days`}</dd>
    </div>
  );
}

/**
 * NEO-787 — an admin's usage counts, under the dashboard's action tiles: how
 * many users, cards in collections (binders) and cards in inventory (boxes)
 * there are, each with what was added in the last 7 days. The numbers are the
 * nightly count (`adminUsage.compute`), so the block says when it was taken.
 *
 * Only a superadmin gets the Everyone / Without admins toggle (the server
 * sends the second view to nobody else); every other admin sees the Everyone
 * counts. The choice lives in the URL (`?usage=no-admins`, absent means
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
  if (!usage) return null;

  const snapshot = usage.status === "ready" ? usage.snapshot : null;
  const canExclude = snapshot?.withoutAdmins !== undefined;
  const noAdmins = canExclude && params.get(USAGE_PARAM) === USAGE_NO_ADMINS;
  const view = snapshot ? ((noAdmins ? snapshot.withoutAdmins : snapshot.everyone) ?? snapshot.everyone) : null;

  const pick = (excludeAdmins: boolean) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (excludeAdmins) next.set(USAGE_PARAM, USAGE_NO_ADMINS);
        else next.delete(USAGE_PARAM);
        return next;
      },
      { replace: true },
    );

  return (
    <section aria-labelledby={HEADING_ID} className="min-w-0 max-w-2xl">
      <RailHeading id={HEADING_ID} {...(snapshot ? { note: `As of ${asOf(snapshot.computedAt)}` } : {})}>
        Usage
      </RailHeading>
      {canExclude && (
        <div role="group" aria-label="Who to count" className="mb-3 flex flex-wrap gap-2">
          <NeonButton variant="secondary" outline={noAdmins} aria-pressed={!noAdmins} onClick={() => pick(false)}>
            Everyone
          </NeonButton>
          <NeonButton variant="secondary" outline={!noAdmins} aria-pressed={noAdmins} onClick={() => pick(true)}>
            Without admins
          </NeonButton>
        </div>
      )}
      {usage.status === "loading" && (
        <>
          <p role="status" className="sr-only">
            Counting usage.
          </p>
          <div aria-hidden="true" className="grid gap-3 sm:grid-cols-3">
            {STATS.map(({ key }) => (
              <div key={key} className={TILE} />
            ))}
          </div>
        </>
      )}
      {usage.status === "none" && <p className="text-sm text-ink-2">{"Counts arrive after tonight's run."}</p>}
      {view && (
        <dl className="grid gap-3 sm:grid-cols-3">
          {STATS.map(({ key, label }) => (
            <Stat key={key} label={label} stat={view[key]} />
          ))}
        </dl>
      )}
    </section>
  );
}
