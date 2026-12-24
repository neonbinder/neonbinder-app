/**
 * NEO-939 — keep what the server says next from the page, with no hook in the
 * product or in Convex (the same decision as support/convex-action-hold.ts:
 * do it at the network).
 *
 * A state that lasts only while a server job runs ("Reading…" on a card's
 * serial number) goes by in about a second when the job's answer is recorded,
 * so whether a spec sees it is luck. This helper sits on the Convex sync
 * WebSocket (`page.routeWebSocket`) and, once armed, holds the first server
 * frame whose text matches, and every frame after it, until the spec releases
 * them in order. Nothing is rewritten: the page shows the server's own earlier
 * state, exactly as it would had the job been slow.
 *
 * DEPENDS ON CONVEX'S INTERNAL SYNC PROTOCOL — written against convex 1.49.0
 * (see support/column-sync-fault.ts for the full notes). What it assumes: the
 * client speaks JSON text frames on `<deployment>/api/<version>/sync`, a query's
 * new value arrives in a server frame as plain JSON, and frames must be applied
 * in order. Hold for a few asserts only: the client reconnects when the server
 * is silent for long, and a mutation's `await` waits for the frames held here.
 */
import type { Page } from "@playwright/test";

export interface ConvexTransitionHold {
  /** Hold from the next server frame that matches. */
  arm(match: RegExp): void;
  /** True once a matching frame has come and is being kept from the page. */
  holding(): boolean;
  /** Hand every held frame to the page, in order. Throws when nothing is held. */
  release(): void;
}

/** Install before `signIn`: the route must be in place before the page opens its sync socket. */
export async function holdConvexTransition(page: Page): Promise<ConvexTransitionHold> {
  let match: RegExp | null = null;
  /** The frames held, each sent on by its own socket. */
  let held: (() => void)[] | null = null;

  await page.routeWebSocket(
    (url) => /^wss?:$/.test(url.protocol) && /^\/api\/[^/]+\/sync$/.test(url.pathname),
    (ws) => {
      // Page to server, and both closes, pass through by default.
      const server = ws.connectToServer();
      server.onMessage((frame) => {
        if (!held && match && typeof frame === "string" && match.test(frame)) {
          held = [];
          match = null;
        }
        if (held) held.push(() => ws.send(frame));
        else ws.send(frame);
      });
    },
  );

  return {
    arm(next) {
      match = next;
    },
    holding: () => held !== null,
    release() {
      if (!held) {
        throw new Error(
          "convex-transition-hold: nothing is held. Did a matching frame come after arm()? " +
            "If it did, Convex's sync protocol may have changed (written against convex 1.49.0).",
        );
      }
      const frames = held;
      held = null;
      for (const send of frames) send();
    },
  };
}
