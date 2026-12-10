import { useConvex } from "convex/react";
import { useEffect, useRef } from "react";
import { useSearchParams } from "react-router";
import { api } from "../../convex/_generated/api";
import { DRILL_PARAMS, serializeDrillPath } from "./useDrillUrlState";

/**
 * NEO-780 — `/admin/set-builder?set=<id>` opens the Set Builder on that set.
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
 * been rewritten.
 */

/** The levels a set's chain runs through, root first. */
const SET_CHAIN = ["sport", "year", "manufacturer", "setName"] as const;

/** The id of a bare deep link: `set` set, nothing of the drill above it. */
export function bareSetParam(params: URLSearchParams): string | null {
  const set = params.get(DRILL_PARAMS.setName)?.trim();
  if (!set || params.get(DRILL_PARAMS.sport)?.trim()) return null;
  return set;
}

export default function SetDeepLinkResolver({ setId }: { setId: string }) {
  const convex = useConvex();
  const [, setSearchParams] = useSearchParams();
  const write = useRef(setSearchParams);
  useEffect(() => {
    write.current = setSearchParams;
  });

  useEffect(() => {
    let live = true;
    const settle = (ids: string[]) => {
      if (!live) return;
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

  return (
    <div role="status" className="p-6 text-center text-sm text-ink-3">
      Pulling up that set…
    </div>
  );
}
