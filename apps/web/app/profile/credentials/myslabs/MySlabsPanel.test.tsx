/**
 * NEO-749 — Profile → Credentials → MySlabs. The panel's own logic against a
 * mocked Convex: each connection state, the key form (masked, never shows a
 * stored value, Replace key asks again, buttons inert while a request is in
 * flight), the three settings in place and their defaults, the webhook URL and
 * its Copy button, and Disconnect's confirm and its "still up" alert.
 */

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { Theme } from "@radix-ui/themes";
import { getFunctionName } from "convex/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { expectAccessibleInBothModes } from "@/lib/testing/axe";
import { MYSLABS_KEYS_URL } from "@/lib/marketplace/listing-copy";

type Connection = {
  configured: boolean;
  paused: boolean;
  connected: boolean;
  needsReauth: boolean;
  sellerConflict: boolean;
  settings: { minimumCents: number; allowOffers: boolean; shippingCents: number; minimumOfferPercent: number };
  testMode: boolean;
  webhookUrl: string | null;
};

let connection: Connection | undefined;
const fns: Record<string, ReturnType<typeof vi.fn>> = {};
const fn = (name: string) => (fns[name] ??= vi.fn());
let optimistic: ((local: unknown, args: { on: boolean }) => void) | undefined;

const spokenAlerts = () => screen.queryAllByRole("alert").filter((a) => (a.textContent ?? "") !== "");

vi.mock("convex/react", () => {
  // Stable per function, as Convex's own hooks are: the panel's effects depend on them.
  const bound = new Map<string, unknown>();
  const bind = (ref: Parameters<typeof getFunctionName>[0]) => {
    const name = getFunctionName(ref);
    if (!bound.has(name)) {
      const call = (...args: unknown[]) => (fn(name) as (...a: unknown[]) => unknown)(...args);
      bound.set(
        name,
        Object.assign(call, {
          withOptimisticUpdate: (update: typeof optimistic) => {
            optimistic = update;
            return call;
          },
        }),
      );
    }
    return bound.get(name);
  };
  return { useQuery: () => connection, useMutation: bind, useAction: bind };
});

import MySlabsPanel from "./MySlabsPanel";

const WEBHOOK = "https://test.convex.site/webhooks/myslabs/abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOP1";
const KEY = "bXktaWQ6bXktc2VjcmV0LXZhbHVl";

function state(over: Partial<Connection> = {}): Connection {
  return {
    configured: true,
    paused: false,
    connected: false,
    needsReauth: false,
    sellerConflict: false,
    settings: { minimumCents: 1000, allowOffers: true, shippingCents: 0, minimumOfferPercent: 70 },
    testMode: false,
    webhookUrl: null,
    ...over,
  };
}

function renderPanel(onHoldChange?: (holding: boolean) => void) {
  const tree = () => (
    <Theme>
      <MemoryRouter initialEntries={["/profile/credentials?platform=myslabs"]}>
        <MySlabsPanel onHoldChange={onHoldChange} />
      </MemoryRouter>
    </Theme>
  );
  const view = render(tree());
  return { ...view, rerenderFresh: () => view.rerender(tree()) };
}

const keyField = () => screen.getByLabelText("MySlabs key") as HTMLInputElement;
const typeKey = (text: string) => fireEvent.change(keyField(), { target: { value: text } });

beforeEach(() => {
  optimistic = undefined;
  for (const name of Object.keys(fns)) delete fns[name];
  connection = state();
  fn("myslabsConnect:saveKey").mockResolvedValue({ ok: true });
  fn("myslabsConnect:disconnect").mockResolvedValue({ ok: true, notEnded: 0 });
  fn("myslabsConnect:setMinimum").mockResolvedValue(null);
  fn("myslabsConnect:setShipping").mockResolvedValue(null);
  fn("myslabsConnect:setOffers").mockResolvedValue(null);
  fn("myslabsConnect:setMinimumOffer").mockResolvedValue(null);
});
afterEach(cleanup);

describe("Profile → Credentials → MySlabs, connection", () => {
  it("loading says so, and nothing else draws", () => {
    connection = undefined;
    renderPanel();
    expect(screen.getByRole("heading", { level: 2, name: "MySlabs" })).toBeTruthy();
    expect(screen.getByText("Checking your MySlabs connection…")).toBeTruthy();
    expect(screen.queryByLabelText("MySlabs key")).toBeNull();
    expect(screen.queryByRole("heading", { name: "Listing settings" })).toBeNull();
  });

  it("not hooked up on this NeonBinder: says so, with no key field and no settings", () => {
    connection = state({ configured: false });
    renderPanel();
    expect(screen.getByText("MySlabs isn't hooked up on this NeonBinder yet.")).toBeTruthy();
    expect(screen.queryByLabelText("MySlabs key")).toBeNull();
    expect(screen.queryByRole("button", { name: "Save key" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Listing settings" })).toBeNull();
  });

  it("test mode is said on a deployment wired to the stand-in", () => {
    connection = state({ testMode: true });
    renderPanel();
    expect(screen.getByText("Test mode: this NeonBinder talks to a stand-in MySlabs, so nothing lists for real.")).toBeTruthy();
  });

  it("not connected: where to find the key, the Approved Seller note, the consent, and a masked key field", () => {
    renderPanel();
    const field = keyField();
    expect(field.type).toBe("password");
    expect(field.getAttribute("autocomplete")).toBe("off");
    const link = screen.getByRole("link", { name: "Find your key on MySlabs (opens in a new tab)" });
    expect(link.getAttribute("href")).toBe(MYSLABS_KEYS_URL);
    expect(link.getAttribute("href")).toBe("https://www.myslabs.com/api/v2/keys");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toContain("noopener");
    expect(screen.getByText(/NeonBinder never fetches it for you, and you need an Approved Seller account\./)).toBeTruthy();
    expect(screen.getByText("Heads up: connecting starts listing")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save key" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Replace key" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Disconnect MySlabs" })).toBeNull();
  });

  it("an empty save asks for the key and sends nothing", () => {
    renderPanel();
    fireEvent.click(screen.getByRole("button", { name: "Save key" }));
    expect(fns["myslabsConnect:saveKey"]).not.toHaveBeenCalled();
    expect(screen.getByText("Paste your MySlabs key first.")).toBeTruthy();
    expect(keyField().getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(keyField());
  });

  it("saving sends the trimmed key once, holds the page and the button while it is out, then says it's saved and clears the field", async () => {
    let finish: (v: unknown) => void = () => {};
    fn("myslabsConnect:saveKey").mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const hold = vi.fn();
    const view = renderPanel(hold);
    typeKey(`  ${KEY}\n`);
    fireEvent.click(screen.getByRole("button", { name: "Save key" }));
    expect(fns["myslabsConnect:saveKey"]).toHaveBeenCalledWith({ key: KEY });
    const busy = screen.getByRole("button", { name: "Saving key…" });
    expect(busy.getAttribute("aria-disabled")).toBe("true");
    expect(busy.getAttribute("aria-busy")).toBe("true");
    expect(hold).toHaveBeenLastCalledWith(true);
    expect(screen.getByText("Checking your key with MySlabs…")).toBeTruthy();
    // A second press, or Enter in the field, sends nothing more.
    fireEvent.click(busy);
    fireEvent.submit(keyField().closest("form")!);
    expect(fns["myslabsConnect:saveKey"]).toHaveBeenCalledTimes(1);

    connection = state({ connected: true, webhookUrl: WEBHOOK });
    await act(async () => finish({ ok: true }));
    view.rerenderFresh();
    await waitFor(() => expect(screen.getByText("Key saved. MySlabs is connected.")).toBeTruthy());
    expect(hold).toHaveBeenLastCalledWith(false);
    expect(screen.queryByLabelText("MySlabs key")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { level: 2, name: "MySlabs" })));
  });

  it("\"Key saved\" is only said while the key is live: a pause or a dead key since then silences it", async () => {
    const view = renderPanel();
    typeKey(KEY);
    connection = state({ connected: true });
    fireEvent.click(screen.getByRole("button", { name: "Save key" }));
    await waitFor(() => expect(fns["myslabsConnect:saveKey"]).toHaveBeenCalled());
    view.rerenderFresh();
    await waitFor(() => expect(screen.getByText("Key saved. MySlabs is connected.")).toBeTruthy());
    for (const over of [{ paused: true }, { needsReauth: true }, { sellerConflict: true }]) {
      connection = state({ connected: true, ...over });
      view.rerenderFresh();
      expect(screen.queryByText(/^Key saved\./)).toBeNull();
    }
    connection = state({ connected: true });
    view.rerenderFresh();
    expect(screen.getByText("Key saved. MySlabs is connected.")).toBeTruthy();
  });

  it("a refusal is the server's own sentence, in an alert, and the pasted key stays for another go", async () => {
    fn("myslabsConnect:saveKey").mockResolvedValue({
      ok: false,
      error: "MySlabs didn't accept that key. Copy it again from your MySlabs API keys page and paste it here.",
    });
    renderPanel();
    typeKey(KEY);
    fireEvent.click(screen.getByRole("button", { name: "Save key" }));
    await waitFor(() => expect(spokenAlerts()).toHaveLength(1));
    expect(spokenAlerts()[0].textContent).toMatch(/^MySlabs didn't accept that key\./);
    expect(keyField().value).toBe(KEY);
    // The button is live again.
    expect(screen.getByRole("button", { name: "Save key" }).getAttribute("aria-disabled")).toBeNull();
  });

  it("a request that never lands says so plainly", async () => {
    fn("myslabsConnect:saveKey").mockRejectedValue(new Error("network"));
    renderPanel();
    typeKey(KEY);
    fireEvent.click(screen.getByRole("button", { name: "Save key" }));
    await waitFor(() => expect(spokenAlerts()[0]?.textContent).toBe("Couldn't reach MySlabs to save your key. Give it another try."));
  });

  it("connected: never shows a stored key, and Replace key asks for the whole key again", async () => {
    connection = state({ connected: true });
    renderPanel();
    expect(screen.getByText("Rockin' on MySlabs.")).toBeTruthy();
    expect(screen.queryByLabelText("MySlabs key")).toBeNull();
    expect(document.querySelector("input[type=password]")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Replace key" }));
    expect(keyField().value).toBe("");
    expect(keyField().type).toBe("password");
    expect(document.activeElement).toBe(keyField());
    expect(screen.getByRole("link", { name: /Find your key on MySlabs/ })).toBeTruthy();
    // The way back out leaves the saved key alone, and focus on the button that opened it.
    fireEvent.click(screen.getByRole("button", { name: "Keep current key" }));
    expect(screen.queryByLabelText("MySlabs key")).toBeNull();
    expect(fns["myslabsConnect:saveKey"]).not.toHaveBeenCalled();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Replace key" })));
    // Replacing for real sends the new key.
    fireEvent.click(screen.getByRole("button", { name: "Replace key" }));
    typeKey("bmV3LWtleQ==");
    fireEvent.click(screen.getByRole("button", { name: "Save key" }));
    expect(fns["myslabsConnect:saveKey"]).toHaveBeenCalledWith({ key: "bmV3LWtleQ==" });
    await waitFor(() => expect(screen.getByText("Key saved. MySlabs is connected.")).toBeTruthy());
    expect(screen.queryByLabelText("MySlabs key")).toBeNull();
    expect(screen.getByRole("button", { name: "Replace key" })).toBeTruthy();
  });

  it("a key that stopped working asks for it again, keeps the settings, and offers Disconnect", () => {
    connection = state({ connected: true, needsReauth: true });
    renderPanel();
    expect(screen.getByText("Your MySlabs key stopped working.")).toBeTruthy();
    expect(screen.getByText(/Nothing goes up or comes in until you add it again\. Your settings stay saved\./)).toBeTruthy();
    expect(keyField().value).toBe("");
    expect(screen.getByRole("button", { name: "Save key" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Disconnect MySlabs" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Listing settings" })).toBeTruthy();
  });

  it("paused for everyone: says so, takes no key, and still lets a connected seller disconnect", () => {
    connection = state({ connected: true, paused: true });
    renderPanel();
    expect(screen.getByText("MySlabs is on a break. Your changes wait here and go up when it's back.")).toBeTruthy();
    expect(screen.queryByLabelText("MySlabs key")).toBeNull();
    expect(screen.getByRole("button", { name: "Disconnect MySlabs" })).toBeTruthy();
  });

  it("paused and never connected: nothing to press", () => {
    connection = state({ paused: true });
    renderPanel();
    expect(screen.getByText(/^MySlabs is on a break\./)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Save key" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Disconnect MySlabs" })).toBeNull();
  });

  it("a seller account another NB account lists from: says so and offers Disconnect", () => {
    connection = state({ connected: true, sellerConflict: true });
    renderPanel();
    expect(screen.getByText(/^That MySlabs seller account already lists from another NeonBinder account/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Disconnect MySlabs" })).toBeTruthy();
    expect(screen.queryByLabelText("MySlabs key")).toBeNull();
  });
});

describe("Profile → Credentials → MySlabs, Disconnect", () => {
  it("asks first, then disconnects, holding the page while it runs, and says every slab is down", async () => {
    connection = state({ connected: true });
    let finish: (v: unknown) => void = () => {};
    fn("myslabsConnect:disconnect").mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const hold = vi.fn();
    const view = renderPanel(hold);
    fireEvent.click(screen.getByRole("button", { name: "Disconnect MySlabs" }));
    expect(hold).toHaveBeenLastCalledWith(true);
    const dialog = screen.getByRole("dialog", { name: "Disconnect MySlabs?" });
    expect(dialog.textContent).toContain("We take down every MySlabs slab NeonBinder put up");
    expect(dialog.textContent).toContain("Slabs you made on MySlabs yourself stay untouched.");
    fireEvent.click(within(dialog).getByRole("button", { name: "Yes, disconnect" }));
    await waitFor(() => expect(fns["myslabsConnect:disconnect"]).toHaveBeenCalledWith({}));
    const working = within(dialog).getByRole("button", { name: "Disconnecting…" }) as HTMLButtonElement;
    expect(working.disabled || working.getAttribute("aria-disabled") === "true").toBe(true);
    connection = state({ connected: false });
    await act(async () => finish({ ok: true, notEnded: 0 }));
    view.rerenderFresh();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(hold).toHaveBeenLastCalledWith(false);
    expect(screen.getByText("Disconnected from MySlabs. Every slab NeonBinder put up there is down.")).toBeTruthy();
    // Disconnect is gone: focus lands on the key field.
    await waitFor(() => expect(document.activeElement).toBe(keyField()));
  });

  it("paused: disconnecting draws no key form, so focus lands on the heading and nothing lingers to steal it later", async () => {
    connection = state({ connected: true, paused: true });
    const view = renderPanel();
    fireEvent.click(screen.getByRole("button", { name: "Disconnect MySlabs" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Yes, disconnect" }));
    connection = state({ connected: false, paused: true });
    await waitFor(() => expect(fns["myslabsConnect:disconnect"]).toHaveBeenCalled());
    view.rerenderFresh();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { level: 2, name: "MySlabs" })));
    // The pause lifts: the key form draws, and focus stays where the seller has put it.
    connection = state({ connected: false, paused: false });
    view.rerenderFresh();
    expect(keyField()).toBeTruthy();
    expect(document.activeElement).not.toBe(keyField());
  });

  it("a pending move to a field that can't draw (not hooked up here) is dropped, not held for later", async () => {
    connection = state({ connected: true });
    const view = renderPanel();
    fireEvent.click(screen.getByRole("button", { name: "Disconnect MySlabs" }));
    connection = state({ connected: true, configured: false });
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Yes, disconnect" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    view.rerenderFresh();
    connection = state({ configured: true });
    view.rerenderFresh();
    expect(keyField()).toBeTruthy();
    expect(document.activeElement).not.toBe(keyField());
  });

  it("backing out of the confirm leaves it connected and puts focus back on Disconnect", async () => {
    connection = state({ connected: true });
    renderPanel();
    fireEvent.click(screen.getByRole("button", { name: "Disconnect MySlabs" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(fns["myslabsConnect:disconnect"]).not.toHaveBeenCalled();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Disconnect MySlabs" })));
  });

  it("slabs NB couldn't take down are counted in an alert", async () => {
    connection = state({ connected: true });
    fn("myslabsConnect:disconnect").mockResolvedValue({ ok: true, notEnded: 2 });
    const view = renderPanel();
    fireEvent.click(screen.getByRole("button", { name: "Disconnect MySlabs" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Yes, disconnect" }));
    connection = state({ connected: false });
    view.rerenderFresh();
    await waitFor(() => expect(spokenAlerts()).toHaveLength(1));
    expect(spokenAlerts()[0].textContent).toBe(
      "Disconnected, but 2 NeonBinder slabs are still up on MySlabs and we couldn't take them down. End them on MySlabs so nothing sells that you no longer have.",
    );
  });

  it("one left is said in the singular", async () => {
    connection = state({ connected: true });
    fn("myslabsConnect:disconnect").mockResolvedValue({ ok: true, notEnded: 1 });
    renderPanel();
    fireEvent.click(screen.getByRole("button", { name: "Disconnect MySlabs" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Yes, disconnect" }));
    await waitFor(() => expect(spokenAlerts()[0]?.textContent).toMatch(/^Disconnected, but 1 NeonBinder slab is still up on MySlabs and we couldn't take it down\./));
  });

  it("a disconnect that didn't happen says so in the dialog, which stays up", async () => {
    connection = state({ connected: true });
    fn("myslabsConnect:disconnect").mockResolvedValue({ ok: false, notEnded: 3 });
    renderPanel();
    fireEvent.click(screen.getByRole("button", { name: "Disconnect MySlabs" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Yes, disconnect" }));
    await waitFor(() => expect(within(screen.getByRole("dialog")).getByText("Couldn't disconnect from MySlabs. Give it another try.")).toBeTruthy());
  });
});

describe("Profile → Credentials → MySlabs, listing settings", () => {
  // Settings show connected or not (a seller sets them before saving the key).
  beforeEach(() => {
    connection = state({ connected: true });
  });

  it("not connected yet: the settings are there, above the key field and Save key, so they are set before connecting starts listing", () => {
    connection = state();
    renderPanel();
    const heading = screen.getByRole("heading", { level: 3, name: "Listing settings" });
    const before = (a: Node, b: Node) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(before(heading, keyField())).toBe(true);
    expect(before(screen.getByRole("button", { name: "Save settings" }), screen.getByRole("button", { name: "Save key" }))).toBe(true);
    expect(before(screen.getByLabelText("Minimum price ($)"), keyField())).toBe(true);
    expect(before(screen.getByLabelText("Shipping ($)"), keyField())).toBe(true);
    expect((screen.getByRole("checkbox", { name: "Take offers" }) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText("Minimum price ($)") as HTMLInputElement).value).toBe("10");
    // The webhook's token is minted on connect, so it waits for one.
    expect(screen.queryByRole("heading", { name: "Webhook" })).toBeNull();
  });

  it("not connected yet: a settings save and the offers switch go through before any key is saved", async () => {
    connection = state();
    renderPanel();
    fireEvent.click(screen.getByRole("checkbox", { name: "Take offers" }));
    await waitFor(() => expect(fn("myslabsConnect:setOffers")).toHaveBeenCalledWith({ on: false }));
    fireEvent.change(screen.getByLabelText("Minimum price ($)"), { target: { value: "25" } });
    fireEvent.click(screen.getByRole("button", { name: "Save settings" }));
    await waitFor(() => expect(fn("myslabsConnect:setMinimum")).toHaveBeenCalledWith({ cents: 2500 }));
    expect(fn("myslabsConnect:saveKey")).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByText("Saved. These apply to every slab NeonBinder makes.")).toBeTruthy());
  });

  it("not connected, the key field keeps its own focus behaviour: an empty save lands focus on the key, not the settings", () => {
    connection = state();
    renderPanel();
    fireEvent.click(screen.getByRole("button", { name: "Save key" }));
    expect(document.activeElement).toBe(keyField());
  });

  it("the settings are never rebuilt when a key is saved or removed: typed amounts, the Saved line and the same nodes all survive", async () => {
    connection = state();
    const view = renderPanel();
    const minimum = screen.getByLabelText("Minimum price ($)") as HTMLInputElement;
    const region = screen.getByRole("region", { name: "Listing settings" });
    fireEvent.change(minimum, { target: { value: "25" } });
    fireEvent.change(screen.getByLabelText("Shipping ($)"), { target: { value: "3" } });
    // A save that landed, so its line is up before the key goes in.
    fireEvent.click(screen.getByRole("button", { name: "Save settings" }));
    await waitFor(() => expect(screen.getByText("Saved. These apply to every slab NeonBinder makes.")).toBeTruthy());
    fireEvent.change(minimum, { target: { value: "30" } });
    typeKey(KEY);
    fireEvent.click(screen.getByRole("button", { name: "Save key" }));
    await waitFor(() => expect(fn("myslabsConnect:saveKey")).toHaveBeenCalled());
    connection = state({ connected: true });
    view.rerenderFresh();
    await waitFor(() => expect(screen.getByText("Rockin' on MySlabs.")).toBeTruthy());
    expect(screen.getByRole("region", { name: "Listing settings" })).toBe(region);
    expect(screen.getByLabelText("Minimum price ($)")).toBe(minimum);
    expect(minimum.value).toBe("30");
    expect((screen.getByLabelText("Shipping ($)") as HTMLInputElement).value).toBe("3");
    expect(screen.getByText("Saved. These apply to every slab NeonBinder makes.")).toBeTruthy();
    // And back the other way: disconnected, still the same section.
    connection = state({ connected: false });
    view.rerenderFresh();
    await waitFor(() => expect(screen.getByRole("button", { name: "Save key" })).toBeTruthy());
    expect(screen.getByRole("region", { name: "Listing settings" })).toBe(region);
    expect(minimum.value).toBe("30");
  });

  it("not connected: the intro sits directly above where the key lives, and the whole key block follows the settings", () => {
    connection = state();
    renderPanel();
    const intro = screen.getByText("Connect your MySlabs seller account with its API key.");
    const link = screen.getByRole("link", { name: "Find your key on MySlabs (opens in a new tab)" });
    const settings = screen.getByRole("region", { name: "Listing settings" });
    const follows = (a: Node, b: Node) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(follows(settings, intro)).toBe(true);
    expect(follows(intro, link)).toBe(true);
    expect(intro.nextElementSibling?.contains(link)).toBe(true);
    // The settings are not inside the heading's section.
    expect(screen.getByRole("heading", { level: 2, name: "MySlabs" }).closest("section")?.contains(settings)).toBe(false);
  });

  it("not hooked up on this NeonBinder: no settings", () => {
    connection = state({ configured: false });
    renderPanel();
    expect(screen.queryByRole("heading", { name: "Listing settings" })).toBeNull();
  });

  it("paused and never connected: the settings still show, with no key form", () => {
    connection = state({ paused: true });
    renderPanel();
    expect(screen.getByRole("heading", { level: 3, name: "Listing settings" })).toBeTruthy();
    expect(screen.queryByLabelText("MySlabs key")).toBeNull();
  });

  it("the defaults: $10 minimum, offers on, $0 shipping, 70% minimum offer", () => {
    renderPanel();
    expect(screen.getByRole("heading", { level: 3, name: "Listing settings" })).toBeTruthy();
    expect((screen.getByLabelText("Minimum price ($)") as HTMLInputElement).value).toBe("10");
    expect((screen.getByLabelText("Shipping ($)") as HTMLInputElement).value).toBe("0");
    expect((screen.getByLabelText("Minimum offer (%)") as HTMLInputElement).value).toBe("70");
    expect((screen.getByRole("checkbox", { name: "Take offers" }) as HTMLInputElement).checked).toBe(true);
  });

  it("shows the seller's own settings, cents and all", () => {
    connection = state({ connected: true, settings: { minimumCents: 1250, allowOffers: false, shippingCents: 399, minimumOfferPercent: 55 } });
    renderPanel();
    expect((screen.getByLabelText("Minimum price ($)") as HTMLInputElement).value).toBe("12.50");
    expect((screen.getByLabelText("Shipping ($)") as HTMLInputElement).value).toBe("3.99");
    expect((screen.getByLabelText("Minimum offer (%)") as HTMLInputElement).value).toBe("55");
    expect((screen.getByRole("checkbox", { name: "Take offers" }) as HTMLInputElement).checked).toBe(false);
  });

  it("saving sends only what changed, in whole cents, and says it saved", async () => {
    connection = state({ connected: true });
    renderPanel();
    fireEvent.change(screen.getByLabelText("Minimum price ($)"), { target: { value: "$12.50" } });
    fireEvent.click(screen.getByRole("button", { name: "Save settings" }));
    await waitFor(() => expect(screen.getByText("Saved. These apply to every slab NeonBinder makes.")).toBeTruthy());
    expect(fns["myslabsConnect:setMinimum"]).toHaveBeenCalledWith({ cents: 1250 });
    expect(fns["myslabsConnect:setShipping"]).not.toHaveBeenCalled();
    expect((screen.getByLabelText("Minimum price ($)") as HTMLInputElement).value).toBe("12.50");
  });

  it("the minimum offer saves as a whole percent, and nothing else is sent", async () => {
    renderPanel();
    fireEvent.change(screen.getByLabelText("Minimum offer (%)"), { target: { value: "85%" } });
    fireEvent.click(screen.getByRole("button", { name: "Save settings" }));
    await waitFor(() => expect(screen.getByText("Saved. These apply to every slab NeonBinder makes.")).toBeTruthy());
    expect(fns["myslabsConnect:setMinimumOffer"]).toHaveBeenCalledWith({ percent: 85 });
    expect(fns["myslabsConnect:setMinimum"]).not.toHaveBeenCalled();
    expect(fns["myslabsConnect:setShipping"]).not.toHaveBeenCalled();
    expect((screen.getByLabelText("Minimum offer (%)") as HTMLInputElement).value).toBe("85");
  });

  it("an unchanged minimum offer sends nothing", async () => {
    renderPanel();
    fireEvent.change(screen.getByLabelText("Shipping ($)"), { target: { value: "2" } });
    fireEvent.submit(screen.getByLabelText("Minimum offer (%)").closest("form")!);
    await waitFor(() => expect(fns["myslabsConnect:setShipping"]).toHaveBeenCalledWith({ cents: 200 }));
    expect(fns["myslabsConnect:setMinimumOffer"]).not.toHaveBeenCalled();
  });

  it.each(["0", "101", "70.5", "lots", ""])("a minimum offer of %j is marked on its field, focused, and nothing is sent", (text) => {
    renderPanel();
    fireEvent.change(screen.getByLabelText("Minimum offer (%)"), { target: { value: text } });
    fireEvent.click(screen.getByRole("button", { name: "Save settings" }));
    const field = screen.getByLabelText("Minimum offer (%)");
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByText("Enter a whole number from 1 to 100.")).toBeTruthy();
    expect(document.activeElement).toBe(field);
    expect(fns["myslabsConnect:setMinimumOffer"]).not.toHaveBeenCalled();
    expect(fns["myslabsConnect:setMinimum"]).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Minimum price ($)").getAttribute("aria-invalid")).toBeNull();
  });

  it("shipping saves on Enter, and $0 is a real amount", async () => {
    connection = state({ connected: true, settings: { minimumCents: 1000, allowOffers: true, shippingCents: 500, minimumOfferPercent: 70 } });
    renderPanel();
    fireEvent.change(screen.getByLabelText("Shipping ($)"), { target: { value: "0" } });
    fireEvent.submit(screen.getByLabelText("Shipping ($)").closest("form")!);
    await waitFor(() => expect(fns["myslabsConnect:setShipping"]).toHaveBeenCalledWith({ cents: 0 }));
    expect(fns["myslabsConnect:setMinimum"]).not.toHaveBeenCalled();
  });

  it("an amount that isn't dollars is marked on its field, focused, and nothing is sent", () => {
    renderPanel();
    fireEvent.change(screen.getByLabelText("Minimum price ($)"), { target: { value: "ten" } });
    fireEvent.click(screen.getByRole("button", { name: "Save settings" }));
    const field = screen.getByLabelText("Minimum price ($)");
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByText("Enter a dollar amount, like 10 or 12.50.")).toBeTruthy();
    expect(document.activeElement).toBe(field);
    expect(fns["myslabsConnect:setMinimum"]).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Shipping ($)").getAttribute("aria-invalid")).toBeNull();
  });

  it("the button is inert while a save is out", async () => {
    let finish: (v: unknown) => void = () => {};
    fn("myslabsConnect:setMinimum").mockReturnValue(new Promise((resolve) => (finish = resolve)));
    renderPanel();
    fireEvent.change(screen.getByLabelText("Minimum price ($)"), { target: { value: "20" } });
    fireEvent.click(screen.getByRole("button", { name: "Save settings" }));
    const busy = await screen.findByRole("button", { name: "Saving…" });
    expect(busy.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(busy);
    expect(fns["myslabsConnect:setMinimum"]).toHaveBeenCalledTimes(1);
    await act(async () => finish(null));
    await waitFor(() => expect(screen.getByRole("button", { name: "Save settings" })).toBeTruthy());
  });

  it("the server's refusal is said in an alert", async () => {
    fn("myslabsConnect:setMinimum").mockRejectedValue({ data: "Enter a minimum price of $0 or more." });
    renderPanel();
    fireEvent.change(screen.getByLabelText("Minimum price ($)"), { target: { value: "5" } });
    fireEvent.click(screen.getByRole("button", { name: "Save settings" }));
    await waitFor(() => expect(spokenAlerts()[0]?.textContent).toBe("Enter a minimum price of $0 or more."));
  });

  it("the offers switch saves at once, and a failed save is said in an alert", async () => {
    renderPanel();
    fireEvent.click(screen.getByRole("checkbox", { name: "Take offers" }));
    await waitFor(() => expect(fns["myslabsConnect:setOffers"]).toHaveBeenCalledWith({ on: false }));
    expect(spokenAlerts()).toHaveLength(0);
    fn("myslabsConnect:setOffers").mockRejectedValue(new Error("nope"));
    fireEvent.click(screen.getByRole("checkbox", { name: "Take offers" }));
    await waitFor(() =>
      expect(spokenAlerts()[0]?.textContent).toBe("That didn't save, so offers are back how they were. Give it another try."),
    );
  });

  it("the switch flips optimistically on the connection state", () => {
    renderPanel();
    expect(optimistic).toBeTypeOf("function");
    const set = vi.fn();
    const current = state({ connected: true, webhookUrl: WEBHOOK });
    optimistic!({ getQuery: () => current, setQuery: set }, { on: false });
    expect(set).toHaveBeenCalledWith(expect.anything(), {}, { ...current, settings: { ...current.settings, allowOffers: false } });
    const none = vi.fn();
    optimistic!({ getQuery: () => undefined, setQuery: none }, { on: false });
    expect(none).not.toHaveBeenCalled();
  });
});

describe("Profile → Credentials → MySlabs, webhook", () => {
  const writeText = vi.fn();
  beforeEach(() => {
    writeText.mockReset();
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  });

  it("no webhook URL yet, no webhook section", () => {
    renderPanel();
    expect(screen.queryByRole("heading", { name: "Webhook" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Copy webhook URL" })).toBeNull();
  });

  it("shows the seller's own URL, read-only, and Copy puts it on the clipboard and says so", async () => {
    connection = state({ connected: true, webhookUrl: WEBHOOK });
    writeText.mockResolvedValue(undefined);
    renderPanel();
    expect(screen.getByRole("heading", { level: 3, name: "Webhook" })).toBeTruthy();
    const field = screen.getByLabelText("Webhook URL") as HTMLInputElement;
    expect(field.value).toBe(WEBHOOK);
    expect(field.readOnly).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Copy webhook URL" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(WEBHOOK));
    expect(await screen.findByText("Webhook URL copied.")).toBeTruthy();
  });

  it("a clipboard that refuses says how to copy by hand", async () => {
    connection = state({ connected: true, webhookUrl: WEBHOOK });
    writeText.mockRejectedValue(new Error("denied"));
    renderPanel();
    fireEvent.click(screen.getByRole("button", { name: "Copy webhook URL" }));
    expect(await screen.findByText("Couldn't copy. Select the URL and copy it by hand.")).toBeTruthy();
  });

  it("the URL stays on screen with the key gone (a dead key keeps the webhook)", () => {
    connection = state({ connected: true, needsReauth: true, webhookUrl: WEBHOOK });
    renderPanel();
    expect((screen.getByLabelText("Webhook URL") as HTMLInputElement).value).toBe(WEBHOOK);
  });
});

describe("Profile → Credentials → MySlabs, accessibility", () => {
  it("not connected, connected with a webhook, and the Disconnect confirm pass axe in light and dark", async () => {
    const view = renderPanel();
    await expectAccessibleInBothModes(view.container, { label: "MySlabs panel, not connected", rerender: view.rerenderFresh });
    connection = state({ connected: true, webhookUrl: WEBHOOK });
    view.rerenderFresh();
    await expectAccessibleInBothModes(view.container, { label: "MySlabs panel, connected", rerender: view.rerenderFresh });
  });
});

describe("Profile → Credentials → MySlabs, a minimum that takes listings down (NEO-973)", () => {
  const MESSAGE = "2 MySlabs listings are priced under $25.00. They come down on the next sync.";
  const refusal = () =>
    Object.assign(new Error("refused"), {
      data: {
        code: "LISTING_COMES_DOWN",
        platforms: ["myslabs"],
        reasons: [{ platform: "myslabs", reason: "belowMinimum", count: 2, minimumCents: 2500, capped: false }],
        message: MESSAGE,
      },
    });
  const minimumField = () => screen.getByLabelText("Minimum price ($)") as HTMLInputElement;

  async function saveAll() {
    connection = state({ connected: true });
    fn("myslabsConnect:setMinimum").mockImplementation(async (args: { takeDown?: string[] }) => {
      if (!args.takeDown) throw refusal();
      return null;
    });
    renderPanel();
    fireEvent.change(minimumField(), { target: { value: "25" } });
    fireEvent.change(screen.getByLabelText("Shipping ($)"), { target: { value: "4" } });
    fireEvent.change(screen.getByLabelText("Minimum offer (%)"), { target: { value: "80" } });
    const save = screen.getByRole("button", { name: "Save settings" });
    save.focus();
    await act(async () => {
      fireEvent.click(save);
    });
    return screen.getByRole("dialog", { name: "Take these off MySlabs?" });
  }

  it("asks first; a no saves none of the three and keeps what was typed", async () => {
    const dialog = await saveAll();
    expect(within(dialog).getByText(MESSAGE)).toBeTruthy();
    expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Cancel" }));
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    });
    expect(fns["myslabsConnect:setMinimum"]).toHaveBeenCalledTimes(1);
    expect(fn("myslabsConnect:setShipping")).not.toHaveBeenCalled();
    expect(fn("myslabsConnect:setMinimumOffer")).not.toHaveBeenCalled();
    expect(minimumField().value).toBe("25");
    expect((screen.getByLabelText("Shipping ($)") as HTMLInputElement).value).toBe("4");
    expect(spokenAlerts()).toEqual([]);
    expect(screen.queryByText("Saving…")).toBeNull();
    expect(screen.queryByText(/^Saved\./)).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Save settings" })));
  });

  it("a yes sends the minimum again with takeDown and saves the rest", async () => {
    const dialog = await saveAll();
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Yes, take them down" }));
    });
    expect(fns["myslabsConnect:setMinimum"].mock.calls.map((c) => c[0])).toEqual([
      { cents: 2500 },
      { cents: 2500, takeDown: ["myslabs"] },
    ]);
    expect(fns["myslabsConnect:setShipping"]).toHaveBeenCalledWith({ cents: 400 });
    expect(fns["myslabsConnect:setMinimumOffer"]).toHaveBeenCalledWith({ percent: 80 });
    expect(screen.getByText("Saved. These apply to every slab NeonBinder makes.")).toBeTruthy();
  });
});
