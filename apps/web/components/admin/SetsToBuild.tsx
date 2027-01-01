import { useConvex, useMutation } from "convex/react";
import { useEffect, useId, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import NeonButton from "@/components/modules/NeonButton";
import { FROM_PARAM, FROM_SETS_TO_BUILD, SPORT_PARAM } from "@/components/SetUp/steps";
import { useIsAdmin } from "@/src/hooks/useIsAdmin";
import { useSetsToBuild, type SetsToBuild as SetsToBuildList } from "@/src/hooks/useSetsToBuild";

const HEADING_ID = "admin-sets-to-build-heading";
const SELECT_CLASS =
  "min-h-11 w-full rounded-md border border-field-rule bg-field px-3 text-base text-ink focus-outline sm:min-h-10";

export type SetsToBuildDoor = "setUp" | "sync";

/**
 * Where a row's one link goes: the Set Up wizard for a set it accepts, otherwise the Set Builder on that set.
 * The wizard link carries where it came from (NEO-872), and the Sport filter when one is set, so Done returns here.
 */
export function setsToBuildHref(setId: string, door: SetsToBuildDoor, sportId?: string): string {
  if (door === "sync") return `/catalog/set-builder?set=${encodeURIComponent(setId)}`;
  const base = `/catalog/set-builder/set-up?set=${encodeURIComponent(setId)}&${FROM_PARAM}=${FROM_SETS_TO_BUILD}`;
  return sportId ? `${base}&${SPORT_PARAM}=${encodeURIComponent(sportId)}` : base;
}

/**
 * NEO-780 — the Sets to Build page: the sets BSC knows, from the oldest year
 * through the current one, that still need building. Each row carries one
 * door: Set up (the wizard) for a set it accepts, Sync (the Set Builder opened
 * on the set) for every other. The door
 * is read per row, once on mount (`setsToBuildDoor`, which can probe cards, so
 * it is not part of the list); until it answers the row shows its label and
 * sport with the link's space held empty, and a failed read falls back to Sync
 * (the Set Builder always opens). The page's
 * h2 is always drawn; below it sit nothing while the read settles, one short
 * line when the list is empty or the read failed, otherwise the rows.
 * The link's name leads with its visible word and never says "Set Builder".
 */
function SetRow({ set, sportId }: { set: { setId: Id<"selectorOptions">; label: string; sportLabel: string }; sportId?: string }) {
  const convex = useConvex();
  const [door, setDoor] = useState<SetsToBuildDoor | undefined>(undefined);
  useEffect(() => {
    let live = true;
    convex.query(api.setsToBuild.setsToBuildDoor, { setId: set.setId }).then(
      (value) => {
        if (live) setDoor(value);
      },
      (error: unknown) => {
        console.warn("sets to build: a door read failed", error);
        if (live) setDoor("sync");
      },
    );
    return () => {
      live = false;
    };
  }, [convex, set.setId]);
  return (
    <li className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3">
      <div className="min-w-0 flex-1 basis-56">
        <p className="font-semibold text-foreground [overflow-wrap:anywhere]">{set.label}</p>
        <p id={`${HEADING_ID}-sport-${set.setId}`} className="text-sm text-ink-3 [overflow-wrap:anywhere]">
          {set.sportLabel}
        </p>
      </div>
      {door === undefined ? (
        // The link's space, held until the door answers so the row does not jump.
        <span aria-hidden="true" className="invisible">
          <NeonButton outline size="2" tabIndex={-1} disabled>
            Set up
          </NeonButton>
        </span>
      ) : (
        <NeonButton asChild variant={door === "sync" ? "secondary" : "primary"} outline size="2">
          <Link
            to={setsToBuildHref(set.setId, door, sportId)}
            aria-label={`${door === "sync" ? "Sync" : "Set up"} ${set.label}`}
            aria-describedby={`${HEADING_ID}-sport-${set.setId}`}
          >
            {door === "sync" ? "Sync" : "Set up"}
          </Link>
        </NeonButton>
      )}
    </li>
  );
}

/**
 * NEO-1159 — the "Oldest year" select's save. The value is stored on the
 * server (one for every sport), saved on change, then the list is read again.
 * The latest pick wins: every change is accepted and shown at once (on Windows
 * and Linux, arrowing through a closed select changes it once per key), so the
 * select is never disabled. Only one save is ever out; a pick made meanwhile
 * waits, and only the newest waiting pick is sent. The list is read again once
 * the last save has settled. If that last save is refused, the select shows the
 * last year the server stored and `failed` is set.
 */
function useOldestYearSave(list: SetsToBuildList | undefined, pending: boolean, reread: () => void) {
  const setOldestYear = useMutation(api.setsToBuild.setOldestYear);
  // The newest pick, while saves are out.
  const [picked, setPicked] = useState<number | undefined>(undefined);
  // The last year a save stored that no read has answered for yet.
  const [saved, setSaved] = useState<number | undefined>(undefined);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  // Numbered, so picking the same year again still counts as a newer pick.
  const newest = useRef({ year: 0, n: 0 });
  const running = useRef(false);
  // The read made after the last save has answered, so its value is the one to show.
  // Adjusted during render: `reread` and the last save's end land in the same
  // render, where `list` is already undefined until that read answers.
  if (saved !== undefined && !saving && list) setSaved(undefined);
  const drain = async () => {
    running.current = true;
    setSaving(true);
    let stored = false;
    let ok: boolean;
    let sent: { year: number; n: number };
    do {
      sent = newest.current;
      try {
        await setOldestYear({ year: sent.year });
        setSaved(sent.year);
        stored = true;
        ok = true;
      } catch (error) {
        console.warn("sets to build: saving the oldest year failed", error);
        ok = false;
      }
      // Go again for a newer pick, unless the server now holds that year.
    } while (newest.current.n !== sent.n && !(ok && newest.current.year === sent.year));
    running.current = false;
    setSaving(false);
    setPicked(undefined);
    setFailed(!ok);
    if (stored) reread();
  };
  const save = (year: number) => {
    newest.current = { year, n: newest.current.n + 1 };
    setPicked(year);
    setFailed(false);
    if (!running.current) void drain();
  };
  return {
    shown: picked ?? saved,
    saving,
    busy: saving || (saved !== undefined && pending),
    // A stored year has replaced the one whatever list is on hand was read for.
    superseded: saving && saved !== undefined,
    failed,
    save,
  };
}

/**
 * NEO-791 — the Sport filter. The sport lives in the URL (`?sport=<sportId>`),
 * so a reload or a pasted link reopens the same list. A change replaces the
 * history entry: it is a filter, not a place, so Back never steps through
 * choices. An id the sports list does not carry (a stale link) is dropped from
 * the URL once the list is known, and the page reads unfiltered.
 */

export default function SetsToBuild() {
  const { isAdmin } = useIsAdmin();
  const [params, setParams] = useSearchParams();
  const selectId = useId();
  const sportParam = params.get(SPORT_PARAM) ?? "";
  const { list, shown, pending, sports, years, reread, failed } = useSetsToBuild(isAdmin, sportParam || undefined);
  const oldestYearId = useId();
  const oldest = useOldestYearSave(list, pending, reread);
  const dimmed = pending || oldest.saving;
  const known = sports?.some((sport) => sport.sportId === sportParam) ?? false;
  const stale = sportParam !== "" && sports !== undefined && !known;
  useEffect(() => {
    if (!stale) return;
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete(SPORT_PARAM);
        return next;
      },
      { replace: true },
    );
  }, [stale, setParams]);
  const pickSport = (next: string) => {
    setParams(
      (prev) => {
        const p = new URLSearchParams(prev);
        if (next) p.set(SPORT_PARAM, next);
        else p.delete(SPORT_PARAM);
        return p;
      },
      { replace: true },
    );
  };
  const sportLabel = known ? sports?.find((sport) => sport.sportId === sportParam)?.label : undefined;
  // The one polite region: the empty line when nothing is left to build (visible),
  // else "Showing N sets" (screen readers only). Blank while a read is out, so a
  // finished read is always a change of text.
  const resultText = !list || oldest.superseded
    ? ""
    : list.sets.length === 0
      ? sportLabel
        ? `Nothing to build in ${sportLabel}. Totally caught up.`
        : "Nothing to build. Totally caught up."
      : `Showing ${list.sets.length} ${list.sets.length === 1 ? "set" : "sets"}${sportLabel ? ` in ${sportLabel}` : ""}`;
  const count = list && list.sets.length > 0 ? `${list.total.toLocaleString("en-US")}${list.truncated ? "+" : ""}` : null;
  return (
    <section aria-labelledby={HEADING_ID} className="space-y-3">
      <h2 id={HEADING_ID} className="flex flex-wrap items-baseline gap-x-2 text-2xl font-semibold text-foreground">
        <span>
          Sets to Build
          {count && <span className="sr-only">,</span>}
        </span>
        {count && <span className="text-base font-bold text-neon-lime-text">{count}</span>}
      </h2>
      {(sports || years) && (
        <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap">
          {sports && (
            <label htmlFor={selectId} className="block w-full min-w-0 sm:w-64">
              <span className="mb-1 block text-sm font-medium text-ink-2">Sport</span>
              <select
                id={selectId}
                value={known ? sportParam : ""}
                onChange={(e) => pickSport(e.target.value)}
                className={SELECT_CLASS}
              >
                <option value="">All sports</option>
                {sports.map((sport) => (
                  <option key={sport.sportId} value={sport.sportId}>
                    {sport.label}
                  </option>
                ))}
              </select>
            </label>
          )}
          {years && (
            <label htmlFor={oldestYearId} className="block w-full min-w-0 sm:w-64">
              <span className="mb-1 block text-sm font-medium text-ink-2">Oldest year</span>
              <select
                id={oldestYearId}
                value={oldest.shown ?? years.oldest}
                onChange={(e) => oldest.save(Number(e.target.value))}
                aria-busy={oldest.busy ? "true" : undefined}
                className={SELECT_CLASS}
              >
                {years.options.map((year) => (
                  <option key={year} value={year}>
                    {year}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
      )}
      {/* Always mounted, so a screen reader hears the words arrive; a new pick empties it. */}
      <p role="status" className={oldest.failed ? "text-sm text-ink-3" : "sr-only"}>
        {oldest.failed && <>Couldn&rsquo;t save the oldest year. Try again.</>}
      </p>
      {failed && (
        <p role="status" className="text-sm text-ink-3">
          Couldn&rsquo;t load the list. Refresh to try again.
        </p>
      )}
      <p
        role="status"
        className={list && list.sets.length === 0 ? "text-sm text-ink-3 [overflow-wrap:anywhere]" : "sr-only"}
      >
        {resultText}
      </p>
      {shown && shown.sets.length > 0 && (
        <ul
          aria-busy={dimmed ? "true" : "false"}
          className={`divide-y divide-rule-strong rounded-lg border border-rule-strong bg-raised-deep/40 ${dimmed ? "opacity-60" : ""}`}
        >
          {shown.sets.map((set) => (
            <SetRow key={set.setId} set={set} sportId={known ? sportParam : undefined} />
          ))}
        </ul>
      )}
    </section>
  );
}
