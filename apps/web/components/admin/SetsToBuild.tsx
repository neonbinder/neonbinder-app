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
 * NEO-780 — the top of /admin: this year's sets BSC knows that still need
 * building. Each row carries one door: Set up (the wizard) for a set it
 * accepts, Sync (the Set Builder opened on the set) for every other. Draws
 * nothing while the read settles, when it fails, or when the list is empty.
 * The link's name leads with its visible word and never says "Set Builder".
 */
export default function SetsToBuild() {
  const { isAdmin } = useIsAdmin();
  const list = useSetsToBuild(isAdmin);
  if (!list || list.sets.length === 0) return null;
  const count = `${list.total.toLocaleString("en-US")}${list.truncated ? "+" : ""}`;
  return (
    <section aria-labelledby={HEADING_ID} className="mb-6">
      <h2 id={HEADING_ID} className="mb-3 flex flex-wrap items-baseline gap-x-2 text-lg font-semibold text-foreground">
        <span>
          Sets to build
          <span className="sr-only">,</span>
        </span>
        <span className="text-base font-bold text-neon-orange-text">{count}</span>
      </h2>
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
    </section>
  );
}
