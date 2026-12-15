/**
 * NEO-845 — a lane for one-off reads, apart from the shared websocket.
 *
 * `useConvex().query` goes over the same socket as every subscription, and the
 * socket's client gets one Transition per query-set change, sent only when the
 * slowest query in it has finished. A heavy "read once" (a catalogue walk)
 * therefore holds every subscription back with it, however quick the others
 * are. A read on this lane is a plain HTTP request instead
 * (`ConvexHttpClient`), so each answers on its own time and holds nothing.
 *
 * The token is the one the provider uses (`ConvexProviderWithClerk`): Clerk's
 * "convex" JWT. It is asked of Clerk for every read, never kept, so a read
 * always carries a token Clerk still vouches for (Clerk answers from its own
 * cache while the token is good and refreshes it when it is not). A client is
 * made per read for the same reason: nothing shared to race on. The token is
 * never logged. `ready` is false until Clerk has loaded and the user is signed
 * in; a caller waits for it.
 *
 * One retry. A read over plain HTTP has no socket to reconnect for it, so one
 * blip (a dropped request, a server error, a token Clerk had not refreshed yet,
 * `getToken` throwing) would otherwise leave a dashboard section empty. On any
 * failure the read waits about a second and goes once more, and the retry asks
 * Clerk with `skipCache: true` (both token paths), so a stale cached token is
 * not sent twice. A second failure rejects, as a single attempt always did.
 */

import { useAuth } from "@clerk/clerk-react";
import { ConvexHttpClient } from "convex/browser";
import type { FunctionReference, FunctionReturnType, OptionalRestArgs } from "convex/server";
import { useCallback, useRef } from "react";

export type OneOffQuery = <Q extends FunctionReference<"query">>(
  query: Q,
  ...args: OptionalRestArgs<Q>
) => Promise<FunctionReturnType<Q>>;

/** How long a failed read waits before its one retry. */
const RETRY_DELAY_MS = 1000;

export function useOneOffQuery(): { query: OneOffQuery; ready: boolean } {
  const { isLoaded, isSignedIn, getToken, sessionClaims } = useAuth();
  // Read through a ref, so `query` keeps one identity and a caller's effect does not start over on a render.
  const auth = useRef({ getToken, sessionClaims });
  auth.current = { getToken, sessionClaims };

  const query = useCallback(async (ref: FunctionReference<"query">, ...args: unknown[]) => {
    const attempt = async (skipCache: boolean) => {
      const { getToken: token, sessionClaims: claims } = auth.current;
      // The same choice the provider makes: the session's own token when it is already the convex one.
      const jwt =
        claims?.aud === "convex"
          ? await (skipCache ? token({ skipCache: true }) : token())
          : await token(skipCache ? { template: "convex", skipCache: true } : { template: "convex" });
      if (!jwt) throw new Error("No sign-in token for a one-off read.");
      const client = new ConvexHttpClient(import.meta.env.VITE_CONVEX_URL);
      client.setAuth(jwt);
      return client.query(ref, ...(args as [Record<string, unknown>]));
    };
    try {
      return await attempt(false);
    } catch {
      await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
      return attempt(true);
    }
  }, []) as OneOffQuery;

  return { query, ready: isLoaded && isSignedIn === true };
}
