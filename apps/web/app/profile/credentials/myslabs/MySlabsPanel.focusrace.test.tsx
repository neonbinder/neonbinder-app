/**
 * NEO-761 — MySlabs panel: a focus move survives a stale passive effect.
 *
 * The panel sets "where focus goes next" after an action answers, then sets the
 * phase that draws the target. When the Convex Transition that flips
 * `connection` commits just before the action's answer lands, that render's
 * passive effects are still pending; React runs them before the phase render.
 * They must not use up (or drop) a move that belongs to the render after them.
 *
 * This drives React without act(), so a committed render's passive effects are
 * genuinely still pending when the mocked action resolves: a sibling probe
 * resolves the action from its layout effect, i.e. during the very commit of
 * the connection update. Kept in its own file because the rest of the panel's
 * tests run in the act environment.
 */

import { useLayoutEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { getFunctionName } from "convex/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Connection = Record<string, unknown>;
let connection: Connection | undefined;
const fns: Record<string, ReturnType<typeof vi.fn>> = {};
const fn = (name: string) => (fns[name] ??= vi.fn());

vi.mock("convex/react", () => {
  const bound = new Map<string, unknown>();
  const bind = (ref: Parameters<typeof getFunctionName>[0]) => {
    const name = getFunctionName(ref);
    if (!bound.has(name)) {
      const call = (...args: unknown[]) => (fn(name) as (...a: unknown[]) => unknown)(...args);
      bound.set(name, Object.assign(call, { withOptimisticUpdate: () => call }));
    }
    return bound.get(name);
  };
  return { useQuery: () => connection, useMutation: bind, useAction: bind };
});

import MySlabsPanel from "./MySlabsPanel";

const state = (over: Connection = {}): Connection => ({
  configured: true,
  paused: false,
  connected: false,
  needsReauth: false,
  sellerConflict: false,
  settings: { minimumCents: 1000, allowOffers: true, shippingCents: 0, minimumOfferPercent: 70 },
  testMode: false,
  webhookUrl: null,
  ...over,
});

let onCommit: (() => void) | null = null;
function Probe() {
  useLayoutEffect(() => {
    const run = onCommit;
    onCommit = null;
    run?.();
  });
  return null;
}

const button = (host: HTMLElement, name: string) =>
  [...host.querySelectorAll("button")].find((b) => b.textContent === name) as HTMLButtonElement | undefined;
const keyInput = (host: HTMLElement) => host.querySelector('input[type="password"]') as HTMLInputElement | null;

describe("MySlabs panel: a focus move survives the effects of an earlier render", () => {
  let host: HTMLDivElement;
  let root: Root;
  const tree = () => (
    <MemoryRouter>
      <MySlabsPanel />
      <Probe />
    </MemoryRouter>
  );

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
    for (const name of Object.keys(fns)) delete fns[name];
    onCommit = null;
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });
  afterEach(() => {
    root.unmount();
    host.remove();
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  });

  it("Save key: the answer lands in the commit of the connected update, and the heading still takes focus", async () => {
    connection = state();
    let answer!: (v: unknown) => void;
    fn("myslabsConnect:saveKey").mockReturnValue(new Promise((resolve) => (answer = resolve)));
    root.render(tree());
    await vi.waitFor(() => expect(keyInput(host)).not.toBeNull());

    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setValue.call(keyInput(host)!, "abc");
    keyInput(host)!.dispatchEvent(new Event("input", { bubbles: true }));
    await vi.waitFor(() => expect(keyInput(host)!.value).toBe("abc"));
    button(host, "Save key")!.click();
    await vi.waitFor(() => expect(button(host, "Saving key…")).toBeDefined());

    // The Transition that flips `connected` commits; the action's answer lands
    // before that commit's passive effects have run.
    connection = state({ connected: true, webhookUrl: "https://test.convex.site/webhooks/myslabs/t" });
    onCommit = () => answer({ ok: true });
    root.render(tree());

    await vi.waitFor(() => expect(host.textContent).toContain("Key saved. MySlabs is connected."));
    await vi.waitFor(() => expect(document.activeElement).toBe(host.querySelector("h2")));
  });

  it("Yes, disconnect: the answer lands in the commit of the disconnected update, and the key field still takes focus", async () => {
    connection = state({ connected: true, webhookUrl: "https://test.convex.site/webhooks/myslabs/t" });
    let answer!: (v: unknown) => void;
    fn("myslabsConnect:disconnect").mockReturnValue(new Promise((resolve) => (answer = resolve)));
    root.render(tree());
    await vi.waitFor(() => expect(button(host, "Disconnect MySlabs")).toBeDefined());

    button(host, "Disconnect MySlabs")!.click();
    await vi.waitFor(() => expect(button(host, "Yes, disconnect")).toBeDefined());
    button(host, "Yes, disconnect")!.click();
    await vi.waitFor(() => expect(fn("myslabsConnect:disconnect")).toHaveBeenCalled());

    // The Transition that flips `connected` back commits (the key field mounts
    // inside the inert wrapper); the answer lands before its effects have run.
    connection = state({ connected: false });
    onCommit = () => answer({ ok: true, notEnded: 0 });
    root.render(tree());

    await vi.waitFor(() => expect(host.textContent).toContain("Disconnected from MySlabs."));
    await vi.waitFor(() => expect(document.activeElement).toBe(keyInput(host)));
  });
});
