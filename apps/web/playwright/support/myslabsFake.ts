/**
 * NEO-749: how a spec drives the worker's stand-in MySlabs seller: reads the
 * seller's key (to paste into the Credentials panel as a seller would), connects
 * the seller the way Save key does, reads the slabs NeonBinder put up there,
 * moves one through a sale, runs the MySlabs sales poll now, or puts the seller on vacation. Every test
 * deployment's MySlabs is the fake (services/fake-bsc, CONTRACT.md "Fake
 * MySlabs", `MYSLABS_ENVIRONMENT=fake`), one seller per test user, so nothing a
 * spec does here reaches a real marketplace or another shard. This is the one
 * place that asks.
 *
 *   test("...", { tag: ["@collection"] }, async ({ page, signIn, myslabsFake }) => {
 *     await signIn("/profile/credentials?platform=myslabs");
 *     await myslabsFake.connect();
 *     const slabs = await myslabsFake.slabs();
 *     await myslabsFake.sell(slabs[0].id, "paid");
 *     await myslabsFake.pollNow();
 *     await myslabsFake.end(slabs[1].id); // NEO-774: the seller takes a slab down on MySlabs itself
 *     await myslabsFake.setTracking(slabs[0].id, "1Z999AA10123456784"); // NEO-810: the seller ships it
 *   });
 *
 * HOW. A spec cannot call a Convex action, so the helpers open the signed-in
 * worker's second page on `/testing/myslabs-fake?...` (the NEO-749 hop, which
 * calls `api.testing.getMyFakeMyslabsKey` / `connectMyFakeMyslabsSeller` /
 * `listMyMyslabsSlabs` / `markMyMyslabsSlab` / `pollMySalesNow` (and, for
 * `end`, the NEO-774 `?end=<slabId>` hop op; for `vacation`, the NEO-819
 * `setMyMyslabsVacation`) as that
 * worker), read its one status line and close it. The spec's own page is never
 * moved. It mirrors ./ebayFake.ts.
 *
 * FAULTS (NEO-762). `setFaults` makes MySlabs refuse on cue. The rules live on
 * the worker's one fault list with BuySportsCards' and eBay's (./bscFake.ts,
 * "ONE FAULT LIST PER NAMESPACE"), so it replaces only the MySlabs rules and the
 * `bscFake` teardown drops them, red or green. A spec that needs MySlabs to
 * answer again before its end calls `setFaults([])`.
 *
 *   await myslabsFake.setFaults([myslabsFault.refusal(MYSLABS_PATH.slabs, { method: "POST", cardId })]);
 *   await myslabsFake.setFaults([myslabsFault.lostCreate({ cardId, times: 1 })]); // NEO-774
 *
 * VACATION (NEO-819). `vacation(true)` makes the worker's fake seller answer an
 * empty for-sale list, as MySlabs does for a seller on vacation; `vacation(false)`
 * brings it back. The fixture does NOT undo it: a spec that turns it on turns it
 * off before it ends (do it in a `finally`), and the pass's scripted reset also
 * clears it.
 *
 * TEARDOWN. Only the faults (above): the fake keeps a seller's slabs and sales
 * in memory for the namespace until the scripted reset (a pass's seed) or a
 * fake restart, and NeonBinder's own Disconnect takes its slabs down. A spec
 * that connects ends disconnected through the product (Profile -> Credentials
 * -> MySlabs).
 *
 * The key the hop prints is the fake's fixed public pair for the namespace
 * (`fakeBsc.myslabsClient`), never a real seller's key; still, the helper
 * hands it to the caller only and never logs it.
 *
 * Contract helpers only: nothing here asserts product behaviour.
 */
import type { BrowserContext, Page } from "@playwright/test";
import { expect } from "@playwright/test";
import type { BscFake, FakeFaultRule } from "./bscFake";

/** The MySlabs path templates the fake's rules match on (services/fake-bsc/src/myslabs/paths.ts). */
export const MYSLABS_PATH = {
  /** One slab: GET reads it, PUT updates it (a live slab's price, offer or details), DELETE takes it down. */
  slab: "myslabs/api/v2/slabs/:slabId",
  /** The slabs: POST puts a new one up. */
  slabs: "myslabs/api/v2/slabs",
} as const;

/** Builders for the MySlabs rules specs ask for; each reads as the behaviour it makes. */
export const myslabsFault = {
  /**
   * Answer MySlabs' recorded 400 grade refusal (NEO-770, `myslabsRefusal`,
   * services/fake-bsc/CONTRACT.md "Fake MySlabs"). It answers a slab's POST
   * (MYSLABS_PATH.slabs), PUT or DELETE (MYSLABS_PATH.slab). `cardId` is the Convex card
   * id NB sends as `external_id`, so the refusal lands on that one card; leave it
   * out and every matching write is refused. A DELETE has no body to name its card,
   * so a rule with a `cardId` never matches one (NEO-982): leave it out there.
   */
  refusal: (
    pathTemplate: string,
    o: { method: FakeFaultRule["match"]["method"]; cardId?: string; times?: number; ttlS?: number },
  ): FakeFaultRule => ({
    match: { method: o.method, pathTemplate, ...(o.cardId !== undefined ? { cardId: o.cardId } : {}) },
    kind: "myslabsRefusal",
    ...(o.times !== undefined ? { times: o.times } : {}),
    ...(o.ttlS !== undefined ? { ttlS: o.ttlS } : {}),
  }),
  /**
   * NEO-774: lose the answer to a slab create. The fake MAKES the slab (it is
   * live on the seller, with the `external_id` NB sent), then answers the POST
   * 503, so NB never learns its id (`myslabsLostCreate`, services/fake-bsc/
   * CONTRACT.md "Fake MySlabs"). It rides the create only (POST on
   * MYSLABS_PATH.slabs). `cardId` targets one card; `times` (1 is the usual)
   * lets the card's next create through.
   */
  lostCreate: (o: { cardId?: string; times?: number; ttlS?: number } = {}): FakeFaultRule => ({
    match: { method: "POST", pathTemplate: MYSLABS_PATH.slabs, ...(o.cardId !== undefined ? { cardId: o.cardId } : {}) },
    kind: "myslabsLostCreate",
    ...(o.times !== undefined ? { times: o.times } : {}),
    ...(o.ttlS !== undefined ? { ttlS: o.ttlS } : {}),
  }),
};

/** One slab on the worker's fake seller, as the hop prints it. */
export interface FakeSlab {
  /** The fake's slab id (a whole number, as text): MySlabs' order number for its sale. */
  id: string;
  /** The fake's own status word: `ON_SALE`, `PAYMENT_PENDING` or `SOLD`. */
  status: string;
  /** The title NeonBinder sent. */
  title: string;
  /** The price NeonBinder sent, in whole cents. */
  priceCents: number;
  /** The shipping NeonBinder sent, in whole cents. */
  shippingCents: number;
  /**
   * NEO-774: the minimum offer NeonBinder sent, in whole cents (whole dollars
   * since NEO-774, so always a multiple of 100); undefined when the hop prints
   * none (offers off, or a slab with no minimum).
   */
  minimumOfferCents?: number;
}

/** The sale moves the hop's `?as=` takes, in NB's words for MySlabs' webhook events. */
export type SlabSale = "pending" | "paid" | "nonpayment";

const STATUS = /^\[testing-myslabs-fake\] /;
const DONE = /^\[testing-myslabs-fake\] (Seller connected\.|Seller key: |Slabs: |Slab \d+ marked |Slab \d+ ended\.|Slab \d+ tracking set\.|Polled: |Vacation mode (on|off)\.)/;
const FAILED = /^\[testing-myslabs-fake\] (Error:|Give exactly|\?(seller|sell|as|end|tracking|number|vacation)=|Testing mode)/;
/**
 * One slab in the hop's list: `slab <id> <status> $<price> ship $<shipping>[ min $<minimum offer>] "<title>"`
 * (the `min` part since NEO-774, only when the slab carries a minimum offer).
 */
const SLAB = /slab (\d+) (\S+) \$(\d+)\.(\d{2}) ship \$(\d+)\.(\d{2})(?: min \$(\d+)\.(\d{2}))? "([^"]*)"/g;

/**
 * The control a spec drives through the `myslabsFake` fixture. One per test,
 * bound to the signed-in worker's browser context.
 */
export class MyslabsFake {
  constructor(
    private readonly context: BrowserContext,
    /** The worker's fault list, which this shares with BuySportsCards and eBay (the `bscFake` fixture). */
    private readonly faults: BscFake,
    /** The first arrival on a new page pays the app's cold load and Clerk handshake (the suite's LAUNCH_GATE). */
    private readonly arrivalMs: number,
  ) {}

  /**
   * Replace the worker's MySlabs fault rules with `rules` (each on a
   * `myslabs/` template), keeping the other sites' rules; `[]` drops the
   * MySlabs rules only. The `bscFake` teardown drops them at the test's end.
   *
   * Contract: ENTRY the worker is signed in. EXIT the fake holds the rules.
   */
  async setFaults(rules: readonly FakeFaultRule[]): Promise<void> {
    await this.faults.setSiteFaults("myslabs", rules);
  }

  /**
   * The worker's fake seller key, as MySlabs hands one out (base64 of
   * `client_id:client_secret`), for a spec to paste into the Credentials panel.
   *
   * Contract: ENTRY the worker is signed in. EXIT returns the key; nothing is written.
   */
  async key(): Promise<string> {
    const said = await this.hop("seller=key", "Seller key: ");
    const key = said.slice("Seller key: ".length).trim();
    if (!/^[A-Za-z0-9+/=]+$/.test(key)) throw new Error("The fake MySlabs control printed no key it could read.");
    return key;
  }

  /**
   * Connect the worker's fake seller as pasting its key and pressing Save key
   * does: the same connect, listing on, the same drain kick.
   *
   * Contract: ENTRY the worker is signed in. EXIT MySlabs is connected and listing for the worker.
   */
  async connect(): Promise<void> {
    await this.hop("seller=1", "Seller connected.");
  }

  /** The slabs on the worker's fake seller, newest first (the hop shows at most a page of them). */
  async slabs(): Promise<FakeSlab[]> {
    const said = await this.hop("slabs=1", "Slabs: ");
    return [...said.matchAll(SLAB)].map((m) => ({
      id: m[1],
      status: m[2],
      priceCents: Number(m[3]) * 100 + Number(m[4]),
      shippingCents: Number(m[5]) * 100 + Number(m[6]),
      ...(m[7] !== undefined ? { minimumOfferCents: Number(m[7]) * 100 + Number(m[8]) } : {}),
      title: m[9],
    }));
  }

  /** Move one of the worker's slabs through a sale (`paid` by default). NB sees it on its next poll or by the webhook. */
  async sell(slabId: string, as: SlabSale = "paid"): Promise<void> {
    if (!/^[1-9][0-9]*$/.test(slabId)) throw new Error(`Not a slab id: ${slabId}`);
    await this.hop(`sell=${slabId}&as=${as}`, `Slab ${slabId} marked ${as}.`);
  }

  /**
   * NEO-774: end one of the worker's slabs on MySlabs' side, as the seller
   * would on MySlabs itself (the slab is deleted there; NB is not told). The
   * spec's stand-in for "I checked my MySlabs listings and took that one down"
   * before it presses "Not on MySlabs? List it".
   *
   * Contract: ENTRY the worker is signed in; the slab is the worker's and not
   * sold. EXIT the fake no longer holds the slab (`slabs()` leaves it out).
   */
  async end(slabId: string): Promise<void> {
    if (!/^[1-9][0-9]*$/.test(slabId)) throw new Error(`Not a slab id: ${slabId}`);
    await this.hop(`end=${slabId}`, `Slab ${slabId} ended.`);
  }

  /**
   * NEO-810: put `trackingNumber` on one of the worker's paid slabs
   * (`api.testing.setMyMyslabsTracking`), as the seller would on MySlabs.
   * MySlabs names no carrier and no shipped date. NB reads it on its next
   * sales poll (`pollNow`).
   *
   * Contract: ENTRY the slab is the worker's and paid. EXIT the fake reports the tracking number on that slab's sale.
   */
  async setTracking(slabId: string, trackingNumber: string): Promise<void> {
    if (!/^[1-9][0-9]*$/.test(slabId)) throw new Error(`Not a slab id: ${slabId}`);
    await this.hop(`tracking=${slabId}&number=${encodeURIComponent(trackingNumber)}`, `Slab ${slabId} tracking set.`);
  }

  /**
   * NEO-819: put the worker's fake seller on vacation (`true`: its for-sale and
   * no-status lists answer empty) or bring it back (`false`).
   *
   * Contract: ENTRY the worker is signed in. EXIT the fake holds the setting
   * until the next call or the pass's reset; the fixture never undoes it.
   */
  async vacation(on: boolean): Promise<void> {
    const word = on ? "on" : "off";
    await this.hop(`vacation=${word}`, `Vacation mode ${word}.`);
  }

  /**
   * Run the worker's MySlabs sales poll now and wait for it (`api.testing.pollMySalesNow`).
   * Passes whether it, the webhook or the cron's poll stores the sale: assert the screen after it, never the count.
   */
  async pollNow(): Promise<void> {
    await this.hop("poll=1", "Polled: ");
  }

  /** Opens the hop on a second page, waits for its one status line and returns what it said (prefix dropped). */
  private async hop(query: string, expected: string): Promise<string> {
    const control: Page = await this.context.newPage();
    try {
      await control.goto(`/testing/myslabs-fake?${query}`, { waitUntil: "domcontentloaded" });
      // The hop's one status line (role=status, inside <main>).
      const line = control.getByRole("status");
      const done = line.filter({ hasText: DONE });
      const failed = line.filter({ hasText: FAILED });
      await expect(done.or(failed).first()).toBeVisible({ timeout: this.arrivalMs });
      if (await failed.isVisible()) {
        throw new Error(`The fake MySlabs control refused (${expected.trim()}): ${(await failed.innerText()).replace(STATUS, "")}`);
      }
      const said = (await done.innerText()).replace(STATUS, "");
      if (!said.startsWith(expected)) throw new Error(`The fake MySlabs control said something else (wanted ${expected.trim()}): ${said}`);
      return said;
    } finally {
      await control.close();
    }
  }
}

