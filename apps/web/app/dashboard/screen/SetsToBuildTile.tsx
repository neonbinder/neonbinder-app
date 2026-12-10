import { Link } from "react-router";
import { SETS_TO_BUILD_HREF, useSetsToBuildCount } from "./setsToBuild";

/**
 * NEO-780 — an admin's "N sets to build" tile: an action that opens
 * /admin/sets-to-build, where the sets are listed. Nothing at zero, while the count loads, for a
 * non-admin and in the demo (no provider).
 */
export default function SetsToBuildTile() {
  const sets = useSetsToBuildCount();
  if (!sets || sets.count <= 0) return null;
  const n = `${sets.count.toLocaleString("en-US")}${sets.truncated ? "+" : ""}`;
  return (
    <div className="min-w-0 max-w-2xl">
      <Link
        to={SETS_TO_BUILD_HREF}
        className="shadow-offset group flex min-h-11 min-w-0 max-w-sm flex-col gap-1 rounded-2xl border border-rule bg-raised p-4 hover:border-neon-orange focus-outline"
      >
        <span className="text-lg font-bold text-ink [overflow-wrap:anywhere]">
          {`${n} ${sets.count === 1 && !sets.truncated ? "set" : "sets"} to build`}
        </span>
        <span className="text-sm font-semibold text-neon-orange-text underline-offset-2 [overflow-wrap:anywhere] group-hover:underline">
          Open Sets to Build
        </span>
      </Link>
    </div>
  );
}
