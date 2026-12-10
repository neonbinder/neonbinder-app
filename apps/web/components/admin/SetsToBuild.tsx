import { Link } from "react-router";
import NeonButton from "@/components/modules/NeonButton";
import { useIsAdmin } from "@/src/hooks/useIsAdmin";
import { useSetsToBuild } from "@/src/hooks/useSetsToBuild";

const HEADING_ID = "admin-sets-to-build-heading";

export type SetsToBuildDoor = "setUp" | "sync";

/** Where a row's one link goes: the Set Up wizard for a set it accepts, otherwise the Set Builder on that set. */
export function setsToBuildHref(setId: string, door: SetsToBuildDoor): string {
  return door === "sync"
    ? `/admin/set-builder?set=${encodeURIComponent(setId)}`
    : `/admin/set-builder/set-up?set=${encodeURIComponent(setId)}`;
}

/**
 * NEO-780 — the Sets to Build page: this year's sets BSC knows that still need
 * building. Each row carries one door: Set up (the wizard) for a set it
 * accepts, Sync (the Set Builder opened on the set) for every other. The page's
 * h2 is always drawn; below it sit nothing while the read settles, one short
 * line when the list is empty or the read failed, otherwise the rows.
 * The link's name leads with its visible word and never says "Set Builder".
 */
export default function SetsToBuild() {
  const { isAdmin } = useIsAdmin();
  const { list, failed } = useSetsToBuild(isAdmin);
  const count = list && list.sets.length > 0 ? `${list.total.toLocaleString("en-US")}${list.truncated ? "+" : ""}` : null;
  return (
    <section aria-labelledby={HEADING_ID} className="space-y-3">
      <h2 id={HEADING_ID} className="flex flex-wrap items-baseline gap-x-2 text-2xl font-semibold text-foreground">
        <span>
          Sets to Build
          {count && <span className="sr-only">,</span>}
        </span>
        {count && <span className="text-base font-bold text-neon-orange-text">{count}</span>}
      </h2>
      {failed && (
        <p role="status" className="text-sm text-ink-3">
          Couldn&rsquo;t load the list. Refresh to try again.
        </p>
      )}
      {list && list.sets.length === 0 && (
        <p role="status" className="text-sm text-ink-3">
          Nothing to build. Totally caught up.
        </p>
      )}
      {list && list.sets.length > 0 && (
        <ul className="divide-y divide-rule-strong rounded-lg border border-rule-strong bg-raised-deep/40">
          {list.sets.map((set) => (
            <li key={set.setId} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3">
              <div className="min-w-0 flex-1 basis-56">
                <p className="font-semibold text-foreground [overflow-wrap:anywhere]">{set.label}</p>
                <p id={`${HEADING_ID}-sport-${set.setId}`} className="text-sm text-ink-3 [overflow-wrap:anywhere]">
                  {set.sportLabel}
                </p>
              </div>
              <NeonButton asChild variant={set.door === "sync" ? "secondary" : "primary"} outline size="2">
                <Link
                  to={setsToBuildHref(set.setId, set.door)}
                  aria-label={`${set.door === "sync" ? "Sync" : "Set up"} ${set.label}`}
                  aria-describedby={`${HEADING_ID}-sport-${set.setId}`}
                >
                  {set.door === "sync" ? "Sync" : "Set up"}
                </Link>
              </NeonButton>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
