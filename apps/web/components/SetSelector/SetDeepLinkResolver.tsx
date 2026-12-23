import { useConvex } from "convex/react";
import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { api } from "../../convex/_generated/api";
import { DRILL_PARAMS, serializeDrillPath } from "./useDrillUrlState";

/**
 * NEO-780 — `/catalog/set-builder?set=<id>` opens the Set Builder on that set.
 *
 * The drill lives in the URL as a full chain (`?sport=&year=&brand=&set=`,
 * `useDrillUrlState`), and a `set` with nothing above it hangs off nothing, so
 * the cascade would drop it. This resolves the chain once with
 * `getAncestorChain` and rewrites the URL to the full drill with `replace`
 * (Back leaves the Set Builder, it does not step through a half-link). The
 * cascade then restores it the way it restores any pasted link.
 *
 * An id that is not a set row, a row that is gone, or a read that fails opens
 * the Set Builder as it would without the param: `set` is dropped, anything
 * else in the query string stays. The read is a one-shot query rather than a
 * `useQuery`, so a string that is not an id fails here and not in render.
 *
 * Draws only its loading line; the page mounts the cascade once the URL has
 * been rewritten. The page owns the `role="status"` wrapper and keeps it
 * mounted from the first bare `?set=` render, so the line is text added to a
 * live region that already exists (screen readers skip a status that mounts
 * holding its text); the resolver fills it a beat after it mounts. It
 * reports how the read went through `onResult`, so the page can say so when
 * the set is gone.
 */

/** How long the resolver waits before filling the page's live region. */
export const ANNOUNCE_DELAY_MS = 150;

/** The levels a set's chain runs through, root first. */
const SET_CHAIN = ["sport", "year", "manufacturer", "setName"] as const;

/** The id of a bare deep link: `set` set, nothing of the drill above it. */
export function bareSetParam(params: URLSearchParams): string | null {
  const set = params.get(DRILL_PARAMS.setName)?.trim();
  if (!set || params.get(DRILL_PARAMS.sport)?.trim()) return null;
  return set;
}

export default function SetDeepLinkResolver({
  setId,
  onResult,
}: {
  setId: string;
  /** `true` when the id was a set and the drill was written, `false` when it was dropped. */
  onResult?: (found: boolean) => void;
}) {
  const convex = useConvex();
  const [announced, setAnnounced] = useState(false);
  // A beat after mount, so the line lands in a live region that already exists.
  useEffect(() => {
    const t = setTimeout(() => setAnnounced(true), ANNOUNCE_DELAY_MS);
    return () => clearTimeout(t);
  }, []);
  const report = useRef(onResult);
  useEffect(() => {
    report.current = onResult;
  });
  const [, setSearchParams] = useSearchParams();
  const write = useRef(setSearchParams);
  useEffect(() => {
    write.current = setSearchParams;
  });

  useEffect(() => {
    let live = true;
    const settle = (ids: string[]) => {
      if (!live) return;
      report.current?.(ids.length > 0);
      write.current((prev) => serializeDrillPath(ids, prev), { replace: true });
    };
    convex.query(api.selectorOptions.getAncestorChain, { id: setId as never }).then(
      (chain) => {
        const isSet =
          chain.length === SET_CHAIN.length &&
          chain.every((row, i) => row.level === SET_CHAIN[i]) &&
          chain[chain.length - 1]._id === setId;
        settle(isSet ? chain.map((row) => row._id as string) : []);
      },
      () => settle([]),
    );
    return () => {
      live = false;
    };
  }, [convex, setId]);

  if (!announced) return null;
  return <p className="p-6 text-center text-sm text-ink-3">Pulling up that set…</p>;
}
