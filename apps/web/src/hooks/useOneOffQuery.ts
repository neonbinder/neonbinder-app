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
 *
 * `action` is the same lane for a read that is a Convex action (NEO-1159:
 * `setsToBuild`), with the same token and the same one retry.
 */

import { useAuth } from "@clerk/clerk-react";
import { ConvexHttpClient } from "convex/browser";
import type { FunctionReference, FunctionReturnType, OptionalRestArgs } from "convex/server";
import { useCallback, useRef } from "react";

export type OneOffQuery = <Q extends FunctionReference<"query">>(
  query: Q,
  ...args: OptionalRestArgs<Q>
) => Promise<FunctionReturnType<Q>>;

/**
 * NEO-1159 — a READ-ONLY action on the one-off lane. The lane sends a failed
 * call a second time, which is safe only because such an action writes nothing
 * (`setsToBuild.setsToBuild` reads and merges). Never put an action that writes,
 * or calls anything outside, through here: its first attempt may have done its
 * work before the failure.
 */
export type OneOffAction = <A extends FunctionReference<"action">>(
  action: A,
  ...args: OptionalRestArgs<A>
) => Promise<FunctionReturnType<A>>;

/** How long a failed read waits before its one retry. */
const RETRY_DELAY_MS = 1000;

export function useOneOffQuery(): { query: OneOffQuery; action: OneOffAction; ready: boolean } {
  const { isLoaded, isSignedIn, getToken, sessionClaims } = useAuth();
  // Read through a ref, so `query` and `action` keep one identity and a caller's effect does not start over on a render.
  const auth = useRef({ getToken, sessionClaims });
  auth.current = { getToken, sessionClaims };

  const read = useCallback(async <T>(send: (client: ConvexHttpClient) => Promise<T>): Promise<T> => {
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
      return send(client);
    };
    try {
      return await attempt(false);
    } catch {
      await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
      return attempt(true);
    }
  }, []);

  const query = useCallback(
    (ref: FunctionReference<"query">, ...args: unknown[]) =>
      read((client) => client.query(ref, ...(args as [Record<string, unknown>]))),
    [read],
  ) as OneOffQuery;
  const action = useCallback(
    (ref: FunctionReference<"action">, ...args: unknown[]) =>
      read((client) => client.action(ref, ...(args as [Record<string, unknown>]))),
    [read],
  ) as OneOffAction;

  return { query, action, ready: isLoaded && isSignedIn === true };
}
