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
  HANDSHAKE_MS,
  QUIET_MS,
  recoverFromClerkStalls,
  RELOAD_AFTER_MS,
  stallError,
  stallNote,
  withoutOwnFrames,
} from "../playwright/support/clerk-stall.ts";

const T = 1_000_000;
const CLIENT = "GET /v1/client";
const ENVIRONMENT = "POST /v1/environment";
const open = (startedAt, key = CLIENT) => ({ key, startedAt });
const ended = (end, startedAt, endedAt, key = CLIENT) => ({ key, startedAt, endedAt, end });
const at = (now, calls, rest = {}) =>
  decide({ screen: "gate", calls, now, heldSince: T, loadedAt: T, reloaded: false, ...rest });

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
    expect(at(T + 50_000, calls, { reloaded: true })).toBe("wait");
  });

  it("a 5xx whose retry was answered, the page still stuck: the one reload, then the app's own budget", () => {
    const calls = [ended("failed", T, T + 1_000), ended("answered", T + 1_010, T + 1_200)];
    expect(at(T + 1_200 + QUIET_MS, calls)).toBe("wait");
    expect(at(T + 1_200 + RELOAD_AFTER_MS, calls)).toBe("reload");
    expect(at(T + 1_200 + QUIET_MS, calls, { reloaded: true })).toBe("go");
    // The sign-in hop is quiet between its own steps: it gets longer.
    expect(at(T + 1_200 + RELOAD_AFTER_MS, calls, { screen: "signing-in" })).toBe("wait");
    expect(at(T + 1_200 + HANDSHAKE_MS, calls, { screen: "signing-in" })).toBe("reload");
  });

  it("an unanswered request alone never reloads", () => {
    for (let s = 4; s < 60; s += 1) expect(at(T + s * 1_000, [open(T)])).toBe("wait");
  });

  it("an aborted request: no wait", () => {
    expect(at(T + 100 + QUIET_MS, [ended("aborted", T, T + 100)])).toBe("go");
  });

  it("gives up at the cap, and only with the evidence still there", () => {
    expect(at(T + CLERK_CAP_MS, [open(T)])).toBe("give-up");
    expect(at(T + CLERK_CAP_MS, [ended("failed", T, T + 5)], { reloaded: true })).toBe("give-up");
    expect(at(T + CLERK_CAP_MS, [ended("answered", T, T + 5)])).toBe("go");
  });

  it("never waits on a page that stays blank (the bundle blocked)", () => {
    expect(at(T + BLANK_MS - 1, [], { screen: "blank" })).toBe("watch");
    expect(at(T + BLANK_MS, [], { screen: "blank" })).toBe("go");
    expect(at(T + 5_000, [open(T)], { screen: "blank" })).toBe("go");
  });

  it("the sign-in hop: held through its own quiet steps, then the same evidence rule", () => {
    const booted = [ended("answered", T, T + 200)];
    const hop = { screen: "signing-in" };
    expect(at(T + 2_500, booted, hop)).toBe("watch");
    expect(at(T + HANDSHAKE_MS, booted, hop)).toBe("go");
    const ticket = "POST /v1/client/sign_ins";
    expect(at(T + 6_000, [...booted, open(T + 2_000, ticket)], hop)).toBe("wait");
    const refused = [...booted, ended("failed", T + 2_000, T + 2_500, ticket)];
    expect(at(T + 3_000, refused, { screen: "refused" })).toBe("wait");
    expect(at(T + 2_500 + RELOAD_AFTER_MS, refused, { screen: "refused" })).toBe("reload");
  });

  it("the hop's refusal with Clerk answering (a 4xx, our own token call) is not a stall", () => {
    expect(at(T + 100, [ended("answered", T, T + 50)], { screen: "refused" })).toBe("go");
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
    this.goto = async (url) => this.load("goto", `${APP}${url}`);
    this.reload = async () => this.load("reload", this.at);
  }
  load(how, url) {
    this.loads.push(how);
    this.context.emit("request", new FakeRequest(this, "GET", url, true));
    this.at = url;
    this.emit("framenavigated", this.frame);
    this.onLoad(this.loads.length);
    return "response";
  }
  ask(method, path) {
    const request = new FakeRequest(this, method, `${FAPI}${path}`);
    this.context.emit("request", request);
    return {
      answer: (status = 200) => {
        this.context.emit("response", { status: () => status, request: () => request });
        this.context.emit("requestfinished", request);
      },
    };
  }
  mainFrame = () => this.frame;
  url = () => this.at;
  isClosed = () => false;
  getByText(text) {
    const matches = () => (text instanceof RegExp ? text.test(this.screen) : this.screen === text);
    const locator = { first: () => locator, filter: () => locator, isVisible: async () => matches() };
    return locator;
  }
}

function setup() {
  const context = new EventEmitter();
  context.pages = () => [];
  const testInfo = { annotations: [] };
  recoverFromClerkStalls(context, testInfo);
  const page = new FakePage(context);
  context.emit("page", page);
  return { page, testInfo };
}

/** Runs `load` on fake time; `take(ms)` moves the clock, `state()` says whether it returned. */
function held(load) {
  const started = Date.now();
  const out = {};
  load.then(
    () => Object.assign(out, { returned: Date.now() - started }),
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

  it("returns at once from a page with no gate, and leaves nothing on the test", async () => {
    const { page, testInfo } = setup();
    page.screen = "Neon Binder";
    const out = held(page.goto("/"));
    await vi.advanceTimersByTimeAsync(0);
    expect(out).toEqual({ returned: 0 });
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

  it("a landing on the sign-in form during a stall is handed to the spec, not waited on or signed in again", async () => {
    const { page, testInfo } = setup();
    page.screen = "Loading...";
    page.onLoad = () => page.ask("GET", "/v1/client");
    const out = held(page.goto("/collection"));
    await vi.advanceTimersByTimeAsync(7_000);
    page.at = `${APP}/signin`;
    page.screen = "Sign in to Neon Binder";
    await vi.advanceTimersByTimeAsync(300);
    expect(out.returned).toBeLessThanOrEqual(7_300);
    expect(page.loads).toEqual(["goto"]);
    expect(testInfo.annotations[0].description).toContain("the page went to the sign-in form");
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
});
