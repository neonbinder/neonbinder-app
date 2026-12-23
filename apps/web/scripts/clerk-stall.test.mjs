// NEO-584: when the suite waits out a Clerk stall (playwright/support/clerk-stall.ts).
// The decision is pure, so these pin its edges: an app bug on the same "Loading..."
// screen still fails at its normal budget, and only this load's own unanswered or
// failed Clerk requests buy a wait. Then the installed wait itself, on a fake page.
// The test sits here, where vitest collects .mjs (vitest.include.mjs).
import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BLANK_MS,
  CLERK_CAP_MS,
  clerkEvidence,
  decide,
  evidenceOn,
  gaveUpBefore,
  HEALTHY_CAP_MS,
  QUIET_MS,
  recoverFromClerkStalls,
  RELOAD_AFTER_MS,
  stallError,
  stallNote,
  START_JITTER_MS,
  withoutOwnFrames,
} from "../playwright/support/clerk-stall.ts";

const T = 1_000_000;
const CLIENT = "GET /v1/client";
const ENVIRONMENT = "POST /v1/environment";
const TICKET = "POST /v1/client/sign_ins";
const TOUCH = "POST /v1/client/sessions/x/touch";
const open = (startedAt, key = CLIENT) => ({ key, startedAt });
const ended = (end, startedAt, endedAt, key = CLIENT) => ({ key, startedAt, endedAt, end });
const at = (now, calls, rest = {}) =>
  decide({ screen: "gate", calls, now, heldSince: T, loadedAt: T, screenSince: T, reloaded: false, ...rest });

describe("clerkEvidence", () => {
  it("is none while Clerk answers, and for a request open 3 s or less", () => {
    expect(clerkEvidence([], T)).toBeNull();
    expect(clerkEvidence([ended("answered", T, T + 9_000)], T + 9_500)).toBeNull();
    expect(clerkEvidence([open(T)], T + 3_000)).toBeNull();
  });

  it("is unanswered past 3 s, and failed for a 5xx or a network failure", () => {
    expect(clerkEvidence([open(T)], T + 3_001)).toBe("unanswered");
    expect(clerkEvidence([ended("failed", T, T + 100)], T + 200)).toBe("failed");
    expect(clerkEvidence([ended("failed", T, T + 100), open(T, ENVIRONMENT)], T + 5_000)).toBe("unanswered");
  });

  it("ignores a request the page dropped at once, and counts one clerk-js gave up on after 7 s", () => {
    expect(clerkEvidence([ended("aborted", T, T + 200)], T + 30_000)).toBeNull();
    expect(clerkEvidence([ended("aborted", T, T + 7_000), open(T + 7_000)], T + 7_100)).toBe("unanswered");
  });

  it("a late answer to the same request ends unanswered", () => {
    const dropped = ended("aborted", T, T + 7_000);
    expect(clerkEvidence([dropped, ended("answered", T + 7_000, T + 7_100)], T + 7_200)).toBeNull();
    expect(clerkEvidence([dropped, ended("answered", T + 7_000, T + 7_100, ENVIRONMENT)], T + 7_200)).toBe("unanswered");
  });

  it("a failure outlives its answered retry until the one reload, and not after it", () => {
    const calls = [ended("failed", T, T + 100), ended("answered", T + 200, T + 300)];
    expect(clerkEvidence(calls, T + 400)).toBe("failed");
    expect(clerkEvidence(calls, T + 400, true)).toBeNull();
    expect(clerkEvidence(calls.slice(0, 1), T + 400, true)).toBe("failed");
  });
});

describe("gaveUpBefore", () => {
  const dropped = ended("aborted", T, T + 7_000);
  const landed = T + 7_100;

  it("wants GET /v1/client dropped at about 7 s, before the landing", () => {
    expect(gaveUpBefore([], landed)).toBe(false);
    expect(gaveUpBefore([dropped], landed)).toBe(true);
    expect(gaveUpBefore([dropped], T + 7_000)).toBe(true);
    expect(gaveUpBefore([dropped], T + 6_999)).toBe(false); // given up on only after the page had landed
    expect(gaveUpBefore([ended("aborted", T, T + 6_400)], landed)).toBe(false); // the page dropped it
    expect(gaveUpBefore([ended("failed", T, T + 7_000)], landed)).toBe(false); // the connection broke: not what clerk-js does
    expect(gaveUpBefore([ended("aborted", T, T + 7_000, ENVIRONMENT)], landed)).toBe(false);
  });

  it("a call merely still open is not a give-up, however long", () => {
    expect(gaveUpBefore([open(T)], T + 4_000)).toBe(false);
    expect(gaveUpBefore([open(T)], T + 30_000)).toBe(false);
  });

  it("any response before the give-up stands; one after it does not matter", () => {
    const retry = (respondedAt) => ({ ...open(T + 1_000), respondedAt });
    expect(gaveUpBefore([dropped, retry(T + 6_999)], landed)).toBe(false);
    expect(gaveUpBefore([dropped, retry(T + 7_000)], landed)).toBe(false);
    expect(gaveUpBefore([dropped, retry(T + 7_001)], landed)).toBe(true);
    expect(gaveUpBefore([{ ...dropped, respondedAt: T + 6_000 }], landed)).toBe(false); // headers, never a body
  });
});

describe("decide", () => {
  it("goes at once when the page is past its gate, whatever Clerk did", () => {
    expect(at(T, [], { screen: "clear" })).toBe("go");
    expect(at(T + 20_000, [open(T)], { screen: "clear" })).toBe("go");
    expect(at(T + 20_000, [ended("failed", T, T + 19_000)], { screen: "clear" })).toBe("go");
  });

  it("healthy Clerk and a stuck page: no wait, so the app's bug fails at its normal budget", () => {
    const calls = [ended("answered", T, T + 200), ended("answered", T, T + 300, ENVIRONMENT)];
    expect(at(T + 400, calls)).toBe("watch");
    expect(at(T + 300 + QUIET_MS, calls)).toBe("go");
    // A loaded Clerk renewing its session token all the while: the same.
    const token = "POST /v1/client/sessions/x/tokens";
    expect(at(T + 300 + QUIET_MS, [...calls, ended("answered", T + 500, T + 700, token), open(T + 750, token)])).toBe("go");
    // Clerk never asked at all: the same.
    expect(at(T + QUIET_MS, [])).toBe("go");
  });

  it("a Clerk request open for over 3 s: wait", () => {
    expect(at(T + 2_900, [open(T)])).toBe("watch");
    expect(at(T + 3_100, [open(T)])).toBe("wait");
    expect(at(T + 59_000, [open(T)])).toBe("wait");
  });

  it("a 5xx: wait for Clerk's own retry, then one reload, never a second", () => {
    const calls = [ended("failed", T, T + 1_000)];
    expect(at(T + 1_100, calls)).toBe("wait");
    expect(at(T + 1_000 + RELOAD_AFTER_MS, calls)).toBe("reload");
    expect(at(T + 1_000 + RELOAD_AFTER_MS, [...calls, open(T + 2_000)])).toBe("wait"); // still asking
    expect(at(T + 2_000 + RELOAD_AFTER_MS, [...calls, open(T + 2_000)])).toBe("wait");
    expect(at(T + 50_000, calls, { reloaded: true })).toBe("wait");
  });

  it("a 5xx whose retry was answered, the page still stuck: the one reload, then the app's own budget", () => {
    const calls = [ended("failed", T, T + 1_000), ended("answered", T + 1_010, T + 1_200)];
    expect(at(T + 1_200 + QUIET_MS, calls)).toBe("wait");
    expect(at(T + 1_200 + RELOAD_AFTER_MS, calls)).toBe("reload");
    expect(at(T + 1_200 + QUIET_MS, calls, { reloaded: true })).toBe("go");
    // The same while the hop waits for Clerk, whose jitter is shorter than that.
    expect(at(T + 1_200 + START_JITTER_MS, calls, { screen: "starting" })).toBe("wait");
    expect(at(T + 1_200 + RELOAD_AFTER_MS, calls, { screen: "starting" })).toBe("reload");
  });

  it("an unanswered request alone never reloads", () => {
    for (let s = 4; s < 60; s += 1) expect(at(T + s * 1_000, [open(T)])).toBe("wait");
    // Nor one clerk-js gave up on, with nothing asked since.
    expect(at(T + 7_000 + 2 * RELOAD_AFTER_MS, [ended("aborted", T, T + 7_000)])).toBe("wait");
  });

  it("an aborted request: no wait", () => {
    expect(at(T + 100 + QUIET_MS, [ended("aborted", T, T + 100)])).toBe("go");
  });

  it("gives up at the cap, and only with the evidence still there", () => {
    expect(at(T + CLERK_CAP_MS, [open(T)])).toBe("give-up");
    expect(at(T + CLERK_CAP_MS, [ended("failed", T, T + 5)], { reloaded: true })).toBe("give-up");
    expect(at(T + CLERK_CAP_MS, [ended("answered", T, T + 5)])).toBe("go");
  });

  it("the cap is the 60 s Jason approved (2026-12-23, NEO-584)", () => {
    expect(CLERK_CAP_MS).toBe(60_000);
  });

  it("never waits on a page that stays blank (the bundle blocked)", () => {
    expect(at(T + BLANK_MS - 1, [], { screen: "blank" })).toBe("watch");
    expect(at(T + BLANK_MS, [], { screen: "blank" })).toBe("go");
    expect(at(T + 5_000, [open(T)], { screen: "blank" })).toBe("go");
  });

  it("the hop's start: held for its jitter after Clerk's last answer, then not", () => {
    const booted = [ended("answered", T, T + 200)];
    const starting = { screen: "starting" };
    expect(at(T + 199 + START_JITTER_MS, booted, starting)).toBe("watch");
    expect(at(T + 200 + START_JITTER_MS, booted, starting)).toBe("go");
    expect(at(T + 4_000, [open(T + 2_000)], starting)).toBe("watch");
    expect(at(T + 6_000, [open(T + 2_000)], starting)).toBe("wait");
  });

  it("the hop asking for its tokens: the gate's quiet rule from when it says so, so our own slow endpoint is not held for", () => {
    const booted = [ended("answered", T, T + 200)];
    const hop = { screen: "signing-in", screenSince: T + 1_500, clerkLoaded: true };
    expect(at(T + 1_499 + QUIET_MS, booted, hop)).toBe("watch");
    expect(at(T + 1_500 + QUIET_MS, booted, hop)).toBe("go");
    // The ticket call that starts inside it is held for, and is evidence past 3 s.
    expect(at(T + 4_000, [...booted, open(T + 1_800, TICKET)], hop)).toBe("watch");
    expect(at(T + 5_000, [...booted, open(T + 1_800, TICKET)], hop)).toBe("wait");
    // What a loading call did before Clerk loaded is over.
    expect(at(T + 2_500, [ended("failed", T, T + 100, ENVIRONMENT)], hop)).toBe("go");
    expect(at(T + 9_000, [ended("aborted", T, T + 7_000)], hop)).toBe("go");
    // So is a failure whose retry was answered, on the gate the hop leads to.
    const retried = [ended("failed", T, T + 100), ended("answered", T + 200, T + 300)];
    expect(at(T + 2_500, retried, { ...hop, screen: "gate" })).toBe("go");
    expect(at(T + 2_500, retried, { ...hop, screen: "gate", clerkLoaded: false })).toBe("wait");
  });

  it("the hop's refusal: one reload when the client or the ticket call failed, nothing for anything else", () => {
    const refused = { screen: "refused", clerkLoaded: true };
    for (const key of [CLIENT, TICKET]) {
      const calls = [ended("failed", T, T + 500, key)];
      expect(at(T + 1_000, calls, refused)).toBe("wait");
      expect(at(T + 500 + RELOAD_AFTER_MS, calls, refused)).toBe("reload");
      // Answered since: not why the hop refused.
      expect(at(T + 1_000, [...calls, ended("answered", T + 600, T + 700, key)], refused)).toBe("go");
    }
    for (const key of [ENVIRONMENT, "POST /v1/dev_browser", TOUCH]) {
      expect(at(T + 1_000, [ended("failed", T, T + 500, key)], refused), key).toBe("go");
    }
    // Clerk answered (a 4xx, or our own token call refused), or gave no answer: a refusal is final, so no wait.
    expect(at(T + 100, [ended("answered", T, T + 50)], refused)).toBe("go");
    expect(at(T + 100, [], refused)).toBe("go");
    expect(at(T + 8_000, [ended("aborted", T, T + 7_000)], refused)).toBe("go");
    expect(at(T + 8_000, [open(T)], refused)).toBe("go");
  });

  it("a session call buys nothing, open or failed, on any screen", () => {
    for (const screen of ["gate", "starting", "signing-in", "refused"]) {
      for (const call of [open(T, TOUCH), ended("failed", T, T + 100, TOUCH), ended("failed", T, T + 100, "POST /v1/client/sessions/x/tokens")]) {
        expect(evidenceOn(screen, [call], T + 5_000), screen).toBeNull();
        expect(at(T + 5_000, [call], { screen }), screen).toBe("go");
      }
    }
  });

  it("only what Clerk needs to load counts on the gate: not its other calls or files, nor the ticket", () => {
    const failed = (key) => evidenceOn("gate", [ended("failed", T, T + 1, key)], T + 2);
    const load = [CLIENT, "PUT /v1/client", ENVIRONMENT, "POST /v1/dev_browser", "GET /npm/@clerk/clerk-js@5/dist/clerk.browser.js"];
    for (const key of load) expect(failed(key), key).toBe("failed");
    const rest = [TICKET, TOUCH, "GET /v1/me", "GET /v1/client/x", "GET /npm/@clerk/clerk-js@5/dist/ui-common_abc.js"];
    for (const key of rest) expect(failed(key), key).toBeNull();
    expect(evidenceOn("clear", [ended("failed", T, T + 1)], T + 2)).toBeNull();
    expect(evidenceOn("blank", [ended("failed", T, T + 1)], T + 2)).toBeNull();
  });

  it("with no evidence it returns at the absolute limit, whatever Clerk is doing", () => {
    const busy = (now) => [ended("answered", T, now - 100), open(now - 50, ENVIRONMENT)];
    expect(at(T + HEALTHY_CAP_MS - 1, busy(T + HEALTHY_CAP_MS - 1))).toBe("watch");
    expect(at(T + HEALTHY_CAP_MS, busy(T + HEALTHY_CAP_MS))).toBe("go");
    // A page reloading itself does not extend it.
    expect(at(T + HEALTHY_CAP_MS, busy(T + HEALTHY_CAP_MS), { loadedAt: T + HEALTHY_CAP_MS - 10 })).toBe("go");
    // A stall that just ended still gets its quiet time, inside the long cap.
    expect(at(T + 20_100, [ended("answered", T, T + 20_000)], { stalled: true })).toBe("watch");
    expect(at(T + 20_000 + QUIET_MS, [ended("answered", T, T + 20_000)], { stalled: true })).toBe("go");
    expect(at(T + CLERK_CAP_MS, busy(T + CLERK_CAP_MS), { stalled: true })).toBe("go");
  });
});

describe("stallNote / stallError / withoutOwnFrames", () => {
  const stall = { path: "/collection", seconds: 20.34, evidence: "unanswered", reloaded: false, outcome: "loaded" };

  it("says how long, where and what became of it", () => {
    expect(stallNote(stall)).toBe(
      "waited 20.3 s for Clerk on /collection: a Clerk request went unanswered; Clerk then loaded",
    );
    expect(stallNote({ ...stall, evidence: "failed", reloaded: true, outcome: "stuck" })).toBe(
      "waited 20.3 s for Clerk on /collection: a Clerk request failed; the page was reloaded once; Clerk then answered, and the page stayed where it was",
    );
  });

  it("says when the one reload failed, not that Clerk loaded", () => {
    expect(stallNote({ ...stall, evidence: "failed", outcome: "reload-failed" })).toBe(
      "waited 20.3 s for Clerk on /collection: a Clerk request failed; the one reload failed, so the page never recovered",
    );
  });

  it("masks this run's private literals in both", () => {
    vi.stubEnv("REDACT_LITERALS", "quiet-elk-3");
    const text = stallNote({ ...stall, path: "/x/quiet-elk-3" });
    expect(text).toContain("on /x/<redacted>:");
    expect(stallError("on /x/quiet-elk-3").message).toContain("on /x/<redacted>.");
    vi.unstubAllEnvs();
  });

  it("names Clerk at the cap", () => {
    expect(stallError(stallNote({ ...stall, seconds: 60, outcome: "gave-up" })).message).toMatch(
      /^Clerk \(the sign-in service\) is not answering.*waited 60\.0 s for Clerk on \/collection.*Clerk never loaded/,
    );
  });

  it("drops only this helper's frames", () => {
    const error = new Error("boom");
    error.stack =
      "Error: boom clerk-stall.ts:1\n    at load (/r/playwright/support/clerk-stall.ts:9:1)\n    at /r/playwright/tests/a.spec.ts:3:4";
    expect(withoutOwnFrames(error).stack).toBe("Error: boom clerk-stall.ts:1\n    at /r/playwright/tests/a.spec.ts:3:4");
    expect(withoutOwnFrames("text")).toBe("text");
  });
});

// ---- the installed wait -----------------------------------------------------

const APP = "http://localhost:3000";
const FAPI = "https://example-clerk-1.clerk.accounts.dev";
const SECRET = "sess_2aBcDeFgHiJkLmNoPqRsTuVwXyZ";

class FakeRequest {
  constructor(page, method, url, navigation = false) {
    Object.assign(this, { page, _method: method, _url: url, _navigation: navigation, _failure: null });
  }
  url = () => this._url;
  method = () => this._method;
  isNavigationRequest = () => this._navigation;
  frame = () => this.page.frame;
  failure = () => this._failure;
}

/** A page whose screen the test sets; `goto` and `reload` count and commit a new document. */
class FakePage extends EventEmitter {
  constructor(context) {
    super();
    this.context = context;
    this.screen = "";
    this.at = "about:blank";
    this.loads = [];
    this.onLoad = () => {};
    this.frame = { page: () => this };
    // Prototype methods on the real Page: the wait binds and shadows them.
    this.goto = async (url, options) => this.load("goto", url.startsWith("/") ? `${APP}${url}` : url, options);
    this.reload = async (options) => this.load("reload", this.at, options);
  }
  load(how, url, options) {
    this.loads.push(how);
    this.options = options;
    this.context.emit("request", new FakeRequest(this, "GET", url, true));
    this.at = url;
    this.emit("framenavigated", this.frame);
    this.onLoad(this.loads.length);
    return `response ${this.loads.length}`;
  }
  ask(method, path, host = FAPI) {
    const request = new FakeRequest(this, method, `${host}${path}`);
    this.context.emit("request", request);
    return {
      answer: (status = 200) => {
        this.context.emit("response", { status: () => status, request: () => request });
        this.context.emit("requestfinished", request);
      },
      fail: (errorText) => {
        request._failure = { errorText };
        this.context.emit("requestfailed", request);
      },
    };
  }
  mainFrame = () => this.frame;
  url = () => this.at;
  closed = false;
  isClosed = () => this.closed;
  /** What a look does before it answers. */
  beforeLook = async () => {};
  getByText(text) {
    const matches = () => (text instanceof RegExp ? text.test(this.screen) : this.screen === text);
    const locator = { first: () => locator, filter: () => locator, isVisible: async () => (await this.beforeLook(), matches()) };
    return locator;
  }
}

function setup({ existing = false } = {}) {
  const context = new EventEmitter();
  const page = new FakePage(context);
  context.pages = () => (existing ? [page] : []);
  const testInfo = { annotations: [] };
  recoverFromClerkStalls(context, testInfo);
  if (!existing) context.emit("page", page);
  return { page, testInfo };
}

/** Runs `load` on fake time; `take(ms)` moves the clock, `state()` says whether it returned. */
function held(load) {
  const started = Date.now();
  const out = {};
  load.then(
    (value) => Object.assign(out, { returned: Date.now() - started, value }),
    (error) => Object.assign(out, { threw: error, returned: Date.now() - started }),
  );
  return out;
}

describe("recoverFromClerkStalls", () => {
  let warn;
  beforeEach(() => {
    vi.useFakeTimers();
    warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    warn.mockRestore();
  });

  const HOP = "/testing/sign-in?redirect=/collection";
  /** A page stuck on the gate, or on `screen`, whose load asks what `onLoad` says. */
  const stuck = (onLoad, { url = "/collection", screen = "Loading...", ...rest } = {}) => {
    const rig = setup(rest);
    rig.page.screen = screen;
    rig.page.onLoad = (n) => onLoad(rig.page, n);
    return { ...rig, out: held(rig.page.goto(url)) };
  };
  const quick = QUIET_MS + 100;

  it("returns at once from a page with no gate, and leaves nothing on the test", async () => {
    const { page, testInfo } = setup();
    page.screen = "Neon Binder";
    const out = held(page.goto("/"));
    await vi.advanceTimersByTimeAsync(0);
    expect(out).toEqual({ returned: 0, value: "response 1" });
    expect(testInfo.annotations).toEqual([]);
  });

  it("app stuck on Loading... with Clerk answering: returns within a second, no annotation, no reload", async () => {
    const { page, testInfo } = setup();
    page.screen = "Loading...";
    page.onLoad = () => page.ask("GET", "/v1/client").answer();
    const out = held(page.goto("/collection"));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(out.returned).toBeLessThanOrEqual(QUIET_MS + 100);
    expect(out.threw).toBeUndefined();
    expect(page.loads).toEqual(["goto"]);
    expect(testInfo.annotations).toEqual([]);
    expect(warn).not.toHaveBeenCalled();
  });

  it("Clerk unanswered for 20 s: waits, returns once the page is through, and says so without an id", async () => {
    const { page, testInfo } = setup();
    page.screen = "Loading...";
    let client;
    page.onLoad = () => (client = page.ask("GET", `/v1/client?id=${SECRET}`));
    const out = held(page.goto(`/share/${SECRET}?token=abc`));
    await vi.advanceTimersByTimeAsync(20_000);
    expect(out).toEqual({});
    client.answer();
    page.screen = "Your collection";
    await vi.advanceTimersByTimeAsync(300);
    expect(out.returned).toBeLessThan(20_400);
    expect(testInfo.annotations).toEqual([
      {
        type: "clerk-stall",
        description: expect.stringMatching(
          /^waited 20\.\d s for Clerk on \/share\/<id>: a Clerk request went unanswered; Clerk then loaded$/,
        ),
      },
    ]);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it.each([400, 401, 422, 429])("a %i on /v1/environment that leaves the page stuck: Clerk answered, so back at once", async (status) => {
    const { page, testInfo, out } = stuck((p) => {
      p.ask("GET", "/v1/client").answer();
      p.ask("POST", "/v1/environment").answer(status);
    });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(out.returned).toBeLessThanOrEqual(quick);
    expect(page.loads).toEqual(["goto"]);
    expect(testInfo.annotations).toEqual([]);
  });

  it("a 500 that leaves the page stuck: one reload, then through", async () => {
    const { page, testInfo } = setup();
    page.screen = "Loading...";
    page.onLoad = (n) => {
      const call = page.ask("POST", "/v1/dev_browser");
      if (n === 1) return call.answer(500);
      call.answer();
      page.screen = "Your collection";
    };
    const out = held(page.goto("/collection"));
    await vi.advanceTimersByTimeAsync(4_000);
    expect(page.loads).toEqual(["goto", "reload"]);
    expect(out.returned).toBeLessThan(3_600);
    expect(testInfo.annotations[0].description).toContain("a Clerk request failed; the page was reloaded once");
  });

  it("a page that reloads itself while held is judged from its new document", async () => {
    const { page } = setup();
    page.screen = "Loading...";
    page.onLoad = () => page.ask("GET", "/v1/client");
    const out = held(page.goto("/collection"));
    await vi.advanceTimersByTimeAsync(10_000);
    page.load("itself", page.at);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(out).toEqual({});
    page.screen = "Your collection";
    await vi.advanceTimersByTimeAsync(300);
    expect(out.returned).toBeLessThanOrEqual(15_300);
  });

  describe("a landing on the sign-in form", () => {
    const FORM = "Sign in to Neon Binder";
    const land = (page) => {
      page.at = `${APP}/signin`;
      page.screen = FORM;
      page.emit("framenavigated", page.frame);
    };
    /** The environment hangs, so the load is held on evidence; `client(page, n)` is what becomes of each load's GET /v1/client. */
    const held7 = async (client, { load = (page) => page.goto("/collection?tab=1", { timeout: 7_000 }), at = "about:blank" } = {}) => {
      const { page, testInfo } = setup();
      page.at = at;
      page.screen = "Loading...";
      page.onLoad = (n) => {
        page.screen = "Loading...";
        page.ask("POST", "/v1/environment");
        client(page, n);
      };
      const out = held(load(page));
      await vi.advanceTimersByTimeAsync(7_000);
      return { page, testInfo, out };
    };
    const through = (page) => (page.screen = "Your collection");
    /** clerk-js drops the load's GET /v1/client after `ms` and asks again; `retry` gets that second call. */
    const drops = (page, retry = () => {}, ms = 6_900) => {
      const first = page.ask("GET", "/v1/client");
      setTimeout(() => (first.fail("net::ERR_ABORTED"), retry(page.ask("GET", "/v1/client"))), ms);
    };
    const givenUp = (page, n) => (n > 1 ? through(page) : drops(page));
    /** Sent to the form with one load behind it, and left there. */
    const stands = async ({ page, testInfo, out }, loads = ["goto"]) => {
      land(page);
      await vi.advanceTimersByTimeAsync(300);
      expect(out.returned).toBeLessThanOrEqual(7_400);
      expect(page.loads).toEqual(loads);
      return testInfo.annotations;
    };

    it("clerk-js gave up asking who was signed in: the address asked for is opened once more, and it says so", async () => {
      const { page, testInfo, out } = await held7(givenUp);
      land(page);
      await vi.advanceTimersByTimeAsync(600);
      expect(page.loads).toEqual(["goto", "goto"]);
      expect(page.at).toBe(`${APP}/collection?tab=1`);
      expect(page.options.waitUntil).toBe("domcontentloaded");
      expect(page.options.timeout).toBeLessThanOrEqual(CLERK_CAP_MS - 7_000);
      expect(page.options.timeout).toBeGreaterThan(CLERK_CAP_MS - 7_400);
      expect(out.value).toBe("response 1");
      expect(testInfo.annotations.map((a) => a.description)).toEqual([
        expect.stringMatching(
          /^waited 7\.\d s for Clerk on \/collection: a Clerk request went unanswered; clerk-js gave up asking who was signed in, so the app went to the sign-in form, and the page was opened once more; Clerk then loaded$/,
        ),
      ]);
    });

    it("a spec's own reload opens the page it was on, not the form", async () => {
      const { page } = await held7(givenUp, { load: (p) => p.reload(), at: `${APP}/inventory` });
      land(page);
      await vi.advanceTimersByTimeAsync(600);
      expect(page.loads).toEqual(["reload", "goto"]);
      expect(page.at).toBe(`${APP}/inventory`);
    });

    // Jason, 2026-12-23: an answer after clerk-js gave up counts as none.
    it.each([200, 401, 500])("a late answer, a %i just before the landing: opened once more", async (status) => {
      let retry;
      const { page, testInfo, out } = await held7((p, n) => (n > 1 ? through(p) : drops(p, (call) => (retry = call))));
      await vi.advanceTimersByTimeAsync(13_000);
      retry.answer(status);
      await vi.advanceTimersByTimeAsync(20);
      land(page);
      await vi.advanceTimersByTimeAsync(600);
      expect(page.loads).toEqual(["goto", "goto"]);
      expect(out.returned).toBeLessThanOrEqual(20_700);
      expect(testInfo.annotations).toHaveLength(1);
    });

    it("really signed out, and Clerk too late to say so: the second load lands there again, and that stands", async () => {
      const { page, testInfo, out } = await held7((p, n) => (n > 1 ? p.ask("GET", "/v1/client").answer() : drops(p)));
      land(page);
      await vi.advanceTimersByTimeAsync(300);
      land(page);
      await vi.advanceTimersByTimeAsync(300);
      expect(page.loads).toEqual(["goto", "goto"]);
      expect(out.returned).toBeLessThanOrEqual(7_700);
      expect(testInfo.annotations[0].description).toMatch(/was opened once more; the page then went to the sign-in form$/);
    });

    it.each([200, 401, 404, 500, 503])("any response before the give-up, a %i here, and the landing stands", async (status) => {
      const rig = await held7((p, n) => {
        givenUp(p, n);
        p.ask("GET", "/v1/client").answer(status);
      });
      const notes = await stands(rig);
      expect(notes[0].description).toMatch(/a Clerk request (?:went unanswered|failed); the page then went to the sign-in form$/);
    });

    it("the app's own redirect while the call is still open, at 4 s or later: the landing stands", async () => {
      const { page, testInfo, out } = stuck((p) => p.ask("GET", "/v1/client"));
      await vi.advanceTimersByTimeAsync(4_000);
      land(page);
      await vi.advanceTimersByTimeAsync(300);
      expect(out.returned).toBeLessThanOrEqual(4_300);
      expect(page.loads).toEqual(["goto"]);
      // Clerk never answered here, so the note must not say that it loaded.
      expect(testInfo.annotations[0].description).toMatch(/went unanswered; the page then went to the sign-in form$/);
      await stands(await held7((p) => p.ask("GET", "/v1/client")));
    });

    it("given up on only after the landing, before the next look: the landing stands", async () => {
      let call;
      const { page, out } = await held7((p) => (call = p.ask("GET", "/v1/client")));
      await vi.advanceTimersByTimeAsync(10);
      land(page);
      await vi.advanceTimersByTimeAsync(5);
      call.fail("net::ERR_ABORTED");
      await vi.advanceTimersByTimeAsync(300);
      expect(page.loads).toEqual(["goto"]);
      expect(out.returned).toBeLessThanOrEqual(7_400);
    });

    it("no such request on that load: the landing stands", async () => {
      await stands(await held7(() => {}));
      await stands(await held7((p) => p.ask("GET", "/v1/client/sessions/x"))); // another call, not that one
    });

    it("the page dropped it early, not clerk-js: the landing stands", async () => {
      await stands(await held7((p) => p.ask("GET", "/v1/client").fail("net::ERR_ABORTED")));
    });

    it("the connection failed: the landing stands", async () => {
      await stands(await held7((p) => p.ask("GET", "/v1/client").fail("net::ERR_CONNECTION_RESET")));
    });

    it("a load that was on the form from the start is never opened again", async () => {
      const { page, out } = await held7((p) => p.ask("GET", "/v1/client"), {
        load: (p) => p.goto("/signin"),
      });
      expect(out).toEqual({}); // held on its gate like any page
      page.screen = FORM;
      await vi.advanceTimersByTimeAsync(300);
      expect(out.returned).toBeLessThanOrEqual(7_300);
      expect(page.loads).toEqual(["goto"]);
    });

    it("a second landing stands: no third load", async () => {
      const { page, testInfo, out } = await held7((p) => drops(p));
      land(page);
      await vi.advanceTimersByTimeAsync(260);
      expect(page.loads).toEqual(["goto", "goto"]);
      await vi.advanceTimersByTimeAsync(7_000);
      land(page);
      await vi.advanceTimersByTimeAsync(300);
      expect(page.loads).toEqual(["goto", "goto"]);
      expect(out.returned).toBeLessThanOrEqual(14_600);
      expect(testInfo.annotations[0].description).toMatch(/was opened once more; the page then went to the sign-in form$/);
    });

    it("no evidence yet (Clerk's answer only 1 s late): back at once, not opened again", async () => {
      const { page, testInfo, out } = stuck((p) => p.ask("GET", "/v1/client"));
      await vi.advanceTimersByTimeAsync(1_000);
      land(page);
      await vi.advanceTimersByTimeAsync(300);
      expect(out.returned).toBeLessThanOrEqual(1_100);
      expect(page.loads).toEqual(["goto"]);
      expect(testInfo.annotations).toEqual([]);
    });

    it("is inside the same cap", () => {
      const landedAt = (now, rest) =>
        at(now, [ended("aborted", T, T + 7_000)], { screen: "clear", stalled: true, landedAt: now, ...rest });
      expect(landedAt(T + CLERK_CAP_MS - 1)).toBe("reload");
      expect(landedAt(T + CLERK_CAP_MS)).toBe("go");
      expect(landedAt(T + 10_000, { stalled: false })).toBe("go");
      expect(landedAt(T + 10_000, { reloaded: true })).toBe("go");
    });
  });

  it("gives up at 60 s with an error that names Clerk", async () => {
    const { page, testInfo } = setup();
    page.screen = "Loading...";
    page.onLoad = () => page.ask("GET", "/v1/client");
    const out = held(page.goto("/collection"));
    await vi.advanceTimersByTimeAsync(CLERK_CAP_MS + 500);
    expect(out.threw.message).toMatch(/^Clerk \(the sign-in service\) is not answering/);
    expect(out.returned).toBeLessThanOrEqual(CLERK_CAP_MS + 300);
    expect(testInfo.annotations[0].description).toContain("Clerk never loaded");
  });

  it("a request from the document before does not count against the new one", async () => {
    const { page, testInfo } = setup();
    page.screen = "Loading...";
    page.onLoad = () => page.ask("GET", "/v1/client");
    held(page.goto("/collection"));
    await vi.advanceTimersByTimeAsync(5_000);
    page.onLoad = () => page.ask("GET", "/v1/client").answer();
    const out = held(page.goto("/dashboard"));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(out.returned).toBeLessThanOrEqual(QUIET_MS + 100);
    expect(testInfo.annotations).toEqual([]); // the first load was superseded: it says nothing
  });


  it("a request to anyone but Clerk, open or failing, buys no wait", async () => {
    const { page, testInfo, out } = stuck((p) => {
      p.ask("GET", "/v1/client", "https://quiet-elk-3.convex.cloud");
      p.ask("GET", "/v1/client", APP).fail("net::ERR_CONNECTION_RESET");
      p.ask("POST", "/v1/environment", APP).answer(500);
    });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(out.returned).toBeLessThanOrEqual(quick);
    expect(page.loads).toEqual(["goto"]);
    expect(testInfo.annotations).toEqual([]);
  });

  it("a session call that fails on a stuck page: no wait and no reload", async () => {
    const { page, testInfo, out } = stuck((p) => {
      p.ask("GET", "/v1/client").answer();
      p.ask("POST", `/v1/client/sessions/${SECRET}/touch`).answer(500);
      p.ask("POST", `/v1/client/sessions/${SECRET}/tokens`);
    });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(out.returned).toBeLessThanOrEqual(quick);
    expect(page.loads).toEqual(["goto"]);
    expect(testInfo.annotations).toEqual([]);
  });

  it("a network failure waits and reloads once; a dropped request (net::ERR_ABORTED) does neither", async () => {
    const failing = stuck((p, n) => {
      if (n === 1) return p.ask("GET", "/v1/client").fail("net::ERR_CONNECTION_RESET");
      p.screen = "Your collection";
    });
    await vi.advanceTimersByTimeAsync(RELOAD_AFTER_MS - 300);
    expect(failing.out).toEqual({});
    await vi.advanceTimersByTimeAsync(700);
    expect(failing.page.loads).toEqual(["goto", "reload"]);
    expect(failing.out.value).toBe("response 1");

    const aborted = stuck((p) => p.ask("GET", "/v1/client").fail("net::ERR_ABORTED"));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(aborted.out.returned).toBeLessThanOrEqual(quick);
    expect(aborted.page.loads).toEqual(["goto"]);
  });

  it("ignores what the page asked while no load was held", async () => {
    const { page } = setup();
    page.screen = "Your collection";
    await page.goto("/collection");
    const before = page.ask("GET", "/v1/client");
    before.fail("net::ERR_CONNECTION_RESET");
    // A load that commits no new document (a hash or same-page address), so nothing clears the record.
    page.load = () => ((page.screen = "Loading..."), null);
    const out = held(page.goto("/collection#x"));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(out.returned).toBeLessThanOrEqual(quick);
  });

  it("hands back the load's own response, and passes its options on", async () => {
    const { page } = setup();
    page.screen = "Neon Binder";
    const options = { waitUntil: "domcontentloaded", timeout: 45_000 };
    await expect(page.goto("/", options)).resolves.toBe("response 1");
    expect(page.options).toBe(options);
    const again = { timeout: 1 };
    await expect(page.reload(again)).resolves.toBe("response 2");
    expect(page.options).toBe(again);
  });

  it("holds a spec's own reload too, and a page that was open before the install", async () => {
    const { page, testInfo } = setup({ existing: true });
    page.screen = "Loading...";
    let client;
    page.onLoad = () => (client = page.ask("GET", "/v1/client"));
    page.at = `${APP}/collection`;
    const out = held(page.reload());
    await vi.advanceTimersByTimeAsync(10_000);
    expect(out).toEqual({});
    client.answer();
    page.screen = "Your collection";
    await vi.advanceTimersByTimeAsync(300);
    expect(out.value).toBe("response 1");
    expect(testInfo.annotations).toHaveLength(1);
  });

  it("the hop, Clerk healthy, our token endpoint slow: held for its start only", async () => {
    const { page, testInfo, out } = stuck((p) => p.ask("GET", "/v1/client").answer(), {
      url: HOP,
      screen: "[testing] Initializing...",
    });
    await vi.advanceTimersByTimeAsync(1_500);
    expect(out).toEqual({});
    page.screen = "[testing] Requesting testing tokens...";
    await vi.advanceTimersByTimeAsync(6_000);
    expect(out.returned).toBeLessThanOrEqual(1_500 + quick);
    expect(testInfo.annotations).toEqual([]);
  });

  it("the hop stuck on its start, Clerk healthy: held for the jitter, no longer", async () => {
    for (const screen of ["[testing] Initializing...", "[testing] Loading…", "Sleeving the cards…"]) {
      const { out } = stuck((p) => p.ask("GET", "/v1/client").answer(), { url: HOP, screen });
      await vi.advanceTimersByTimeAsync(10_000);
      expect(out.returned, screen).toBeGreaterThanOrEqual(START_JITTER_MS);
      expect(out.returned, screen).toBeLessThanOrEqual(START_JITTER_MS + 100);
    }
  });

  it("the hop's ticket call unanswered for 20 s, then through: waited out", async () => {
    const { page, testInfo, out } = stuck((p) => p.ask("GET", "/v1/client").answer(), {
      url: HOP,
      screen: "[testing] Requesting testing tokens...",
    });
    await vi.advanceTimersByTimeAsync(300);
    page.screen = "[testing] Signing in...";
    const ticket = page.ask("POST", "/v1/client/sign_ins");
    await vi.advanceTimersByTimeAsync(20_000);
    expect(out).toEqual({});
    ticket.answer();
    page.at = `${APP}/collection`;
    page.screen = "Your collection";
    await vi.advanceTimersByTimeAsync(300);
    expect(out.returned).toBeLessThan(20_700);
    expect(testInfo.annotations[0].description).toContain("Clerk then loaded");
  });

  const REFUSALS = [
    "[testing] Error: HTTP 500",
    "[testing] Unexpected sign-in status: needs_factor",
    "[testing] Testing mode is not enabled in this environment.",
  ];
  it.each(REFUSALS)("%s: back at once when Clerk answered, one reload when the ticket call failed", async (screen) => {
    const app = stuck((p) => p.ask("GET", "/v1/client").answer(), { url: HOP, screen });
    await vi.advanceTimersByTimeAsync(10);
    expect(app.out.returned).toBe(0);
    expect(app.testInfo.annotations).toEqual([]);

    const clerk = stuck((p, n) => n === 1 && p.ask("POST", "/v1/client/sign_ins").answer(500), { url: HOP, screen });
    await vi.advanceTimersByTimeAsync(RELOAD_AFTER_MS + 300);
    expect(clerk.page.loads).toEqual(["goto", "reload"]);
  });

  it("Clerk asked over and over and always answering: back at the absolute limit, no error", async () => {
    const { page, testInfo, out } = stuck(() => {});
    for (let ms = 0; ms < 10_000; ms += 1_000) {
      const call = page.ask("GET", "/v1/client");
      await vi.advanceTimersByTimeAsync(900);
      call.answer();
      await vi.advanceTimersByTimeAsync(100);
    }
    expect(out.returned).toBeGreaterThanOrEqual(HEALTHY_CAP_MS);
    expect(out.returned).toBeLessThanOrEqual(HEALTHY_CAP_MS + 100);
    expect(out.threw).toBeUndefined();
    expect(testInfo.annotations).toEqual([]);
  });

  it("a page closed mid-wait: returns, says nothing", async () => {
    const { page, testInfo, out } = stuck((p) => p.ask("GET", "/v1/client"));
    await vi.advanceTimersByTimeAsync(10_000);
    page.closed = true;
    page.beforeLook = async () => {
      throw new Error("Target page, context or browser has been closed");
    };
    await vi.advanceTimersByTimeAsync(300);
    expect(out.returned).toBeLessThanOrEqual(10_300);
    expect(out.threw).toBeUndefined();
    expect(testInfo.annotations).toEqual([]);
  });

  it("unreadable from the third second, Clerk healthy: still back at the absolute limit", async () => {
    const { page, out } = stuck((p) => p.ask("GET", "/v1/client"));
    await vi.advanceTimersByTimeAsync(2_900);
    page.beforeLook = async () => {
      throw new Error("Execution context was destroyed");
    };
    await vi.advanceTimersByTimeAsync(10_000);
    expect(out.returned).toBeGreaterThanOrEqual(HEALTHY_CAP_MS);
    expect(out.returned).toBeLessThanOrEqual(HEALTHY_CAP_MS + 100);
  });

  it("closed under its one reload: returns, says nothing", async () => {
    const { page, testInfo, out } = stuck((p, n) => {
      if (n === 1) return p.ask("GET", "/v1/client").answer(500);
      p.closed = true;
      throw new Error("Target page, context or browser has been closed");
    });
    await vi.advanceTimersByTimeAsync(RELOAD_AFTER_MS + 300);
    expect(page.loads).toEqual(["goto", "reload"]);
    expect(out.value).toBe("response 1");
    expect(testInfo.annotations).toEqual([]);
  });

  it("a page left blank after a stall is not reported as loaded", async () => {
    const { page, testInfo, out } = stuck((p) => p.ask("GET", "/v1/client"));
    await vi.advanceTimersByTimeAsync(5_000);
    page.screen = "";
    await vi.advanceTimersByTimeAsync(300);
    expect(out.value).toBe("response 1");
    expect(testInfo.annotations[0].description).toMatch(/left its sign-in check, with nothing on it yet$/);
  });

  it("a page that reloads itself mid-stall gets its quiet time to ask Clerk again", async () => {
    const { page, out } = stuck((p, n) => n === 1 && p.ask("GET", "/v1/client"));
    await vi.advanceTimersByTimeAsync(10_000);
    page.load("itself", page.at);
    await vi.advanceTimersByTimeAsync(400);
    page.ask("GET", "/v1/client");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(out).toEqual({});
  });

  it("a page stuck after the hop signed in is the app's, whatever Clerk did before it loaded", async () => {
    const { page, testInfo, out } = stuck(
      (p) => {
        p.ask("POST", "/v1/dev_browser").answer(500);
        p.ask("POST", "/v1/dev_browser").answer();
      },
      { url: HOP, screen: "[testing] Initializing..." },
    );
    await vi.advanceTimersByTimeAsync(1_000);
    page.screen = "[testing] Signing in...";
    page.ask("POST", "/v1/client/sign_ins").answer();
    await vi.advanceTimersByTimeAsync(300);
    page.at = `${APP}/collection`;
    page.screen = "Loading...";
    await vi.advanceTimersByTimeAsync(10_000);
    expect(out.returned).toBeLessThanOrEqual(1_600 + quick);
    expect(page.loads).toEqual(["goto"]);
    expect(testInfo.annotations[0].description).toContain("the page stayed where it was");
  });

  it("a page that cannot be read, or never answers the look: back after 7 s", async () => {
    const looks = {
      throws: async () => {
        throw new Error("Execution context was destroyed");
      },
      hangs: () => new Promise(() => {}),
    };
    for (const [how, look] of Object.entries(looks)) {
      const { page, testInfo } = setup();
      page.beforeLook = look;
      const out = held(page.goto("/collection"));
      await vi.advanceTimersByTimeAsync(6_900);
      expect(out, how).toEqual({});
      await vi.advanceTimersByTimeAsync(200);
      expect(out.returned, how).toBeLessThanOrEqual(7_100);
      expect(testInfo.annotations).toEqual([]);
    }
  });

  it("one unreadable moment in a long stall does not end the wait; 7 s of them does, and says so", async () => {
    const { page, testInfo, out } = stuck((p) => p.ask("GET", "/v1/client"));
    await vi.advanceTimersByTimeAsync(15_000);
    page.beforeLook = async () => {
      throw new Error("Execution context was destroyed");
    };
    await vi.advanceTimersByTimeAsync(1_000);
    page.beforeLook = async () => {};
    await vi.advanceTimersByTimeAsync(8_000);
    page.beforeLook = async () => {
      throw new Error("Execution context was destroyed");
    };
    await vi.advanceTimersByTimeAsync(400);
    page.beforeLook = async () => {};
    await vi.advanceTimersByTimeAsync(5_100);
    expect(out).toEqual({});
    page.beforeLook = () => new Promise(() => {});
    await vi.advanceTimersByTimeAsync(7_500);
    expect(out.returned).toBeLessThanOrEqual(37_000);
    expect(testInfo.annotations[0].description).toContain("showed nothing that could be read");
  });

  it("the one reload failing does not fail the load, gets only the time left, and is reported as that", async () => {
    const { page, testInfo } = setup();
    page.screen = "Loading...";
    let call;
    page.onLoad = (n) => {
      if (n === 1) return (call = page.ask("POST", "/v1/dev_browser"));
      page.screen = "This site can't be reached";
      throw new Error("net::ERR_CONNECTION_REFUSED");
    };
    const out = held(page.goto("/collection", { timeout: 45_000 }));
    await vi.advanceTimersByTimeAsync(20_000);
    call.answer(500);
    await vi.advanceTimersByTimeAsync(RELOAD_AFTER_MS + 300);
    expect(page.loads).toEqual(["goto", "reload"]);
    expect(page.options.waitUntil).toBe("domcontentloaded");
    expect(page.options.timeout).toBeLessThanOrEqual(CLERK_CAP_MS - 23_000);
    expect(page.options.timeout).toBeGreaterThan(CLERK_CAP_MS - 23_400);
    expect(out).toEqual({ returned: expect.any(Number), value: "response 1" });
    expect(testInfo.annotations.map((a) => a.description)).toEqual([expect.stringMatching(/the one reload failed/)]);
    expect(testInfo.annotations[0].description).not.toContain("Clerk then loaded");
  });

  it("a load that throws keeps its own error, and leaves the next load clean", async () => {
    const { page, testInfo } = setup();
    page.screen = "Loading...";
    page.onLoad = () => {
      page.ask("GET", "/v1/client").answer(500);
      const error = new Error("page.goto: Timeout 7000ms exceeded.");
      error.stack = `${error.message}\n    at load (/r/playwright/support/clerk-stall.ts:9:1)\n    at /r/a.spec.ts:3:4`;
      throw error;
    };
    const failed = held(page.goto("/collection"));
    await vi.advanceTimersByTimeAsync(0);
    expect(failed.threw.message).toBe("page.goto: Timeout 7000ms exceeded.");
    expect(failed.threw.stack).not.toContain("clerk-stall.ts");
    // No new document, so only the thrown load's own clean-up can have dropped its failed call.
    page.load = () => null;
    const next = held(page.goto("/collection#x"));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(next.returned).toBeLessThanOrEqual(quick);
    expect(testInfo.annotations).toEqual([]);
  });

  it("about:blank returns at once, unread", async () => {
    const { page } = setup();
    page.screen = "Loading...";
    page.beforeLook = vi.fn(async () => {});
    const out = held(page.goto("about:blank"));
    await vi.advanceTimersByTimeAsync(0);
    expect(out.returned).toBe(0);
    expect(page.beforeLook).not.toHaveBeenCalled();
  });

  it("a new document's request alone drops what the old one asked", async () => {
    const { page, testInfo, out } = stuck((p) => p.ask("GET", "/v1/client"));
    await vi.advanceTimersByTimeAsync(2_000);
    page.context.emit("request", new FakeRequest(page, "GET", page.at, true)); // and no commit yet
    await vi.advanceTimersByTimeAsync(1_500);
    expect(out.returned).toBeLessThanOrEqual(2_100);
    expect(testInfo.annotations).toEqual([]);
  });

  it("the commit alone drops what the old document asked after the new one's request", async () => {
    const { page, testInfo, out } = stuck((p) => p.ask("GET", "/v1/client").answer());
    page.context.emit("request", new FakeRequest(page, "GET", page.at, true));
    page.ask("GET", "/v1/client"); // the old document, still running
    await vi.advanceTimersByTimeAsync(1_000);
    expect(out).toEqual({});
    page.emit("framenavigated", page.frame);
    await vi.advanceTimersByTimeAsync(quick);
    expect(out.returned).toBeLessThanOrEqual(1_000 + quick);
    expect(testInfo.annotations).toEqual([]);
  });
});
