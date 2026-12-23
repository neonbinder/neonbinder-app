/**
 * NEO-718 — hold the page's answer to ONE Convex action call, with no hook in
 * the product or in Convex (the same decision as support/column-sync-fault.ts:
 * fake it at the network).
 *
 * A client race ("the admin arrived while the call was still out") needs that
 * call to still be out when the spec acts. A real call on a hand-made set
 * answers in well under a second, so without a hold only timing decides which
 * branch runs. This helper sits on the Convex sync WebSocket
 * (`page.routeWebSocket`) and, once armed, keeps the server's
 * `ActionResponse` to the NEXT call of `udfPath` from the page until the spec
 * releases it. The server has already run the action by then (its writes are
 * live and reach the page as usual); only the page's knowledge that the call
 * ended waits, exactly as a slow action looks to the client.
 *
 * ---------------------------------------------------------------------------
 * DEPENDS ON CONVEX'S INTERNAL SYNC PROTOCOL — written against convex 1.49.0
 * (`node_modules/convex/src/browser/sync/protocol.ts`, `request_manager.ts`).
 * What it assumes (see support/column-sync-fault.ts for the full notes):
 *
 * - The client speaks JSON text frames on `<deployment>/api/<version>/sync`.
 * - Client -> server: `Action { requestId, udfPath, args }` runs an action.
 * - Server -> client: `ActionResponse { requestId, success, result }` answers
 *   it. The client resolves the action's promise on that frame alone (it does
 *   not wait on a Transition), so holding it back delays nothing else.
 * - A reconnect is a new socket, and the client fails an action that was in
 *   flight ("Connection lost while action was in flight"), so a held answer
 *   dies with its socket. `release` throws if nothing is held then.
 *
 * Every other frame, in both directions, passes through untouched and in
 * order. It keys on the action's udfPath only, never on NB data.
 * ---------------------------------------------------------------------------
 */
import type { Page, WebSocketRoute } from "@playwright/test";

/** The Convex client's sync socket: `${wsProtocol}://${origin}/api/${version}/sync`. */
function isConvexSync(url: URL): boolean {
  return /^wss?:$/.test(url.protocol) && /^\/api\/[^/]+\/sync$/.test(url.pathname);
}

/** convex/src/browser/sync/udf_path_utils.ts `canonicalizeUdfPath`. */
function canonical(udfPath: string): string {
  const i = udfPath.lastIndexOf(":");
  const mod = i === -1 ? udfPath : udfPath.slice(0, i);
  const fn = i === -1 ? "default" : udfPath.slice(i + 1);
  return `${mod.replace(/\.js$/, "")}:${fn}`;
}

function parse(frame: string): Record<string, unknown> | null {
  try {
    const msg = JSON.parse(frame) as unknown;
    return msg && typeof msg === "object" ? (msg as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export interface ConvexActionHold {
  /** Hold the answer to the next call of the action made after this. */
  arm(): void;
  /** True once the server has answered the armed call and its answer is being held. */
  holding(): boolean;
  /** Hand the held answer to the page. Throws when nothing is held. */
  release(): void;
  /**
   * End the hold whether or not the answer has come: a held one is handed over now, one still
   * on its way passes when it arrives. For a call too long to wait out with `holding()`.
   *
   * Returns whether the hold was in force until now: the page made the armed call, and has not
   * heard its end. False means nothing was held (no such call since `arm()`, or its socket
   * closed), so what the spec did meanwhile was not under the hold: assert it is true. It never
   * depends on whether the server has answered yet, so a slow call reads the same as a quick one.
   */
  letGo(): boolean;
}

/**
 * Install before `signIn` (the route must be in place before the page opens
 * its sync socket). `udfPath` is canonical `module:function`, e.g.
 * `"setUpFetch:fetchOptions"`.
 */
export async function holdConvexAction(page: Page, udfPath: string): Promise<ConvexActionHold> {
  let armed = false;
  /** The armed call, once the page has sent it: its socket and requestId. */
  let call: { ws: WebSocketRoute; requestId: number } | null = null;
  /** The server's answer to it, held. */
  let held: { ws: WebSocketRoute; frame: string } | null = null;

  await page.routeWebSocket(isConvexSync, (ws) => {
    const server = ws.connectToServer();

    ws.onMessage((frame) => {
      if (armed && typeof frame === "string") {
        const msg = parse(frame);
        if (msg?.type === "Action" && canonical(String(msg.udfPath)) === udfPath) {
          armed = false;
          call = { ws, requestId: msg.requestId as number };
        }
      }
      server.send(frame);
    });

    server.onMessage((frame) => {
      if (call && call.ws === ws && typeof frame === "string") {
        const msg = parse(frame);
        if (msg?.type === "ActionResponse" && msg.requestId === call.requestId) {
          call = null;
          held = { ws, frame };
          return;
        }
      }
      ws.send(frame);
    });

    // Closing either side closes the other (the default this replaces). Only
    // 1000 and 3000-4999 may be passed on; any other code closes without one.
    const reusable = (code: number | undefined): code is number =>
      code === 1000 || (code !== undefined && code >= 3000 && code <= 4999);
    let closed = false;
    ws.onClose((code, reason) => {
      if (closed) return;
      closed = true;
      if (call?.ws === ws) call = null;
      if (held?.ws === ws) held = null;
      void server.close(reusable(code) ? { code, reason } : {}).catch(() => {});
    });
    server.onClose((code, reason) => {
      if (closed) return;
      closed = true;
      if (call?.ws === ws) call = null;
      if (held?.ws === ws) held = null;
      void ws.close(reusable(code) ? { code, reason } : {}).catch(() => {});
    });
  });

  const handOver = ({ ws, frame }: { ws: WebSocketRoute; frame: string }): void => {
    held = null;
    ws.send(frame);
  };

  return {
    arm() {
      armed = true;
      call = null;
      held = null;
    },
    holding: () => held !== null,
    release() {
      if (!held) {
        throw new Error(
          `convex-action-hold: no answer to ${udfPath} is held. Was the call made after arm()? ` +
            "If it was, Convex's sync protocol may have changed (written against convex 1.49.0).",
        );
      }
      handOver(held);
    },
    letGo() {
      const inForce = call !== null || held !== null;
      armed = false;
      call = null;
      if (held) handOver(held);
      return inForce;
    },
  };
}
