/**
 * Waits out a Clerk stall after a full page load (NEO-584).
 *
 * The suite signs in through a Clerk development instance, which now and then
 * stops answering for 20-30 s. The page then sits on its sign-in gate
 * ("Loading...", or "[testing] ..." on /testing/sign-in) and the spec's next 7 s
 * wait fails, with nothing wrong in the app. Asked for by Jason, 2026-12-23
 * (NEO-584): "can we recover from the hang in our tests so that we don't
 * consider this a failure?"
 *
 * `page.goto` and `page.reload` on every page of the context return as before,
 * except while the page is on that gate. Only two things then hold them:
 *
 * 1. Clerk is demonstrably not answering: one of this load's own calls that Clerk
 *    needs to load (its script, /v1/client, /v1/environment, /v1/dev_browser), or
 *    the hop's ticket sign-in, has had no answer for over 3 s, came back 5xx or
 *    failed. They wait for the gate to go, for up to CLERK_CAP_MS. If a FAILED
 *    call left the page stuck with nothing more in flight for 3 s, the page is
 *    reloaded once; an unanswered call never reloads. At the cap they throw,
 *    naming Clerk.
 * 2. No evidence yet, and it is too early to tell: one of those calls is open, or
 *    the last one ended under QUIET_MS ago, or the sign-in hop is in its own start
 *    jitter (START_JITTER_MS). HEALTHY_CAP_MS is the most this holds in all, and
 *    it returns, never throws. So an app bug on the same screen fails at the
 *    spec's normal budget.
 *
 * Session calls (/v1/client/sessions/<id>/touch, tokens) are never evidence: a page
 * that has a session has loaded Clerk. Nor is our own /api/auth/testing: a hop it
 * refuses gets no second try.
 *
 * Not covered, so a stall there is still the spec's red:
 * - on the hop, a ticket sign-in that starts over QUIET_MS after the page began to
 *   ask /api/auth/testing for its tokens, or after a start slower than the jitter.
 *   That endpoint answers in 0.31 s at the 95th percentile (10,000 calls on 16 CI
 *   previews, 2026-12-23; under 1% took over 0.5 s), so it is not held for;
 * - a session call stalling (the end of the hop, a page's Convex token);
 * - a stall with no full load: a click, or a page or context a spec opened itself;
 * - a landing on the sign-in form, but for the one case below. The page is signed
 *   out as far as this file knows, and waiting there would hide a real sign-out bug
 *   (NEO-583).
 *
 * The one landing that is Clerk's doing (Jason, 2026-12-23: "yes lets add that
 * recovery too"): clerk-js gives up on GET /v1/client after 7 s and falls back to the
 * session cookie, which is not written yet just after a sign-in, so the app sends the
 * page to /signin. When a load held on evidence is sent there by the app, and before
 * that landing clerk-js had given up on that load's own GET /v1/client with no response
 * to it by then, the address the spec asked for is opened once more: the same one
 * reload, under the same cap. An answer that comes after the give-up is as good as
 * none (Jason, 2026-12-23), whatever it says: clerk-js asks again, and that answer may
 * even reach the page just before the landing. It cannot be told from a real sign-out
 * on that load; the second load tells them apart, because with Clerk answering a page
 * that is really signed out lands on the form again, and a second landing stands. So
 * does a landing with no such call, with ANY response before the give-up (a 4xx or 5xx
 * included), or with the call merely still open: that is the app's own redirect.
 *
 * Contract for a caller: `goto`'s own options, return value and errors are
 * Playwright's. The wait starts after the load returned, so a recovered `goto` or
 * `reload` may outlast the `timeout` it was given, by up to CLERK_CAP_MS; after the
 * one reload the response returned is still the first load's.
 *
 * Every wait on evidence is a `clerk-stall` annotation on the test and a warning
 * in the log, so stalls stay countable.
 *
 * Detection reads request events only. A route (`page.route`) would turn the
 * browser's HTTP cache off for the whole suite.
 */
import type { BrowserContext, Page, Request, TestInfo } from "@playwright/test";
import { CLERK_SLOW_MS, isClerkApi, maskedPath, pageOf, runLiterals, wireLine } from "./wire-log";

/** The longest a load waits, and only while Clerk is demonstrably not answering (Jason, 2026-12-23, NEO-584). */
export const CLERK_CAP_MS = 60_000;
/** After Clerk's last error, how long its own retries get before the one reload. */
export const RELOAD_AFTER_MS = 3_000;
/** The gate up with no Clerk request in flight for this long: Clerk has nothing left to answer. */
export const QUIET_MS = 500;
/** The sign-in hop's own random pause before it asks for its tokens (app/testing/sign-in/page.tsx), at its longest. */
export const START_JITTER_MS = 2_000;
/** The longest a load is held with no evidence against Clerk, whatever its requests are doing: the suite's UX budget. */
export const HEALTHY_CAP_MS = 7_000;
/** Nothing painted yet: React's first render is due. A page that stays blank is never waited on. */
export const BLANK_MS = 100;
/** One look at the page. A renderer that cannot answer in this long is not Clerk's doing. */
const LOOK_MS = 7_000;

/** One request to Clerk, of the page's current document. `key` (method and path) stays in memory. */
export type ClerkCall = {
  key: string;
  startedAt: number;
  endedAt?: number;
  /** answered: any status under 500, a refusal included. */
  end?: "answered" | "failed" | "aborted";
  /** When a response came, whatever its status and however the call then ended. */
  respondedAt?: number;
};

/**
 * What the page shows: past the gate, nothing yet, the gate, or the sign-in hop:
 * waiting for Clerk to load ("Initializing..."), signing in (Clerk has loaded), refused.
 */
export type Screen = "clear" | "blank" | "gate" | "starting" | "signing-in" | "refused";

export type Evidence = "unanswered" | "failed" | null;

/**
 * Whether Clerk is the one stalling, from this load's own requests to it. A late
 * answer ends "unanswered". It does not end "failed" before the reload: clerk-js
 * can ask again, be answered, and still never load after one 500 (seen with
 * /v1/dev_browser). `settled` (Clerk has loaded, or had its reload) means it does,
 * so what is still stuck is the app's.
 */
export function clerkEvidence(calls: readonly ClerkCall[], now: number, settled = false): Evidence {
  const bad = new Map<string, "unanswered" | "failed">();
  let failed = false;
  for (const call of calls) {
    const waited = (call.endedAt ?? now) - call.startedAt;
    if (call.end === "answered") bad.delete(call.key);
    else if (call.end === "failed") {
      bad.set(call.key, "failed");
      failed = true;
    }
    // Still open, or given up on: clerk-js drops its own request after 7 s and asks again.
    else if (waited > CLERK_SLOW_MS) bad.set(call.key, "unanswered");
  }
  const kinds = [...bad.values()];
  if (kinds.includes("unanswered")) return "unanswered";
  return kinds.length > 0 || (failed && !settled) ? "failed" : null;
}

/** What clerk-js needs to load: its script, the client, the environment and the dev browser. */
const LOAD_CALL = /^[A-Z]+ \/(?:v1\/(?:client|environment|dev_browser)|npm\/@clerk\/clerk-js@[^/]+\/dist\/clerk(?:\.\w+)*\.js)$/;
const CLIENT_CALL = /^[A-Z]+ \/v1\/client$/;
/** The hop's ticket sign-in. */
const TICKET_CALL = /^POST \/v1\/client\/sign_ins$/;

/** The evidence that counts on this screen: only a call the page is stuck for. */
export function evidenceOn(screen: Screen, calls: readonly ClerkCall[], now: number, settled = false): Evidence {
  const only = (counts: (call: ClerkCall) => boolean, loaded: boolean) =>
    clerkEvidence(calls.filter(counts), now, loaded);
  switch (screen) {
    case "gate":
    case "starting":
      return only((call) => LOAD_CALL.test(call.key), settled);
    case "signing-in":
      // Clerk has loaded: what a loading call did before that is over.
      return only((call) => TICKET_CALL.test(call.key) || (!call.end && LOAD_CALL.test(call.key)), true);
    case "refused":
      // An end state: only a failure can have caused it, and only one of the two calls the sign-in is made of.
      return only(
        (call) =>
          (TICKET_CALL.test(call.key) || CLIENT_CALL.test(call.key)) && (call.end === "answered" || call.end === "failed"),
        true,
      );
    default:
      return null;
  }
}

/** clerk-js drops its own GET /v1/client after 7 s; a page that navigates away drops one at any time. Only the time tells them apart. */
export const CLERK_GIVES_UP_MS = 6_500;

/**
 * Whether clerk-js had given up asking Clerk who is signed in when the app went to the
 * sign-in form at `landedAt`: it dropped GET /v1/client itself, and no /v1/client call
 * had a response by then. What came after the give-up does not matter.
 */
export function gaveUpBefore(calls: readonly ClerkCall[], landedAt: number): boolean {
  const gaveUp = calls.find(
    (call) => call.key === "GET /v1/client" && call.end === "aborted" && call.endedAt! - call.startedAt >= CLERK_GIVES_UP_MS,
  );
  if (!gaveUp || gaveUp.endedAt! > landedAt) return false;
  return !calls.some((call) => CLIENT_CALL.test(call.key) && call.respondedAt !== undefined && call.respondedAt <= gaveUp.endedAt!);
}

export type Decision = "go" | "watch" | "wait" | "reload" | "give-up";

/**
 * go: return to the spec. watch: healthy so far, look again. wait: Clerk is
 * stalling, look again. reload: the one reload. give-up: the cap passed.
 */
export function decide(state: {
  screen: Screen;
  calls: readonly ClerkCall[];
  now: number;
  /** When the spec's own load returned: both caps run from here. */
  heldSince: number;
  /** When the current document's load returned (the reload's, after one). */
  loadedAt: number;
  /** When this screen was first seen. */
  screenSince: number;
  reloaded: boolean;
  /** Clerk has loaded in this hold (the hop got past "Initializing..."). */
  clerkLoaded?: boolean;
  /** This hold already saw evidence, so it is a stall being waited out. */
  stalled?: boolean;
  /** When the app itself went to the sign-in form, during this hold. */
  landedAt?: number;
}): Decision {
  const { screen, calls, now, heldSince, loadedAt, screenSince, reloaded } = state;
  if (state.landedAt !== undefined) {
    const recover = state.stalled && !reloaded && now - heldSince < CLERK_CAP_MS && gaveUpBefore(calls, state.landedAt);
    return recover ? "reload" : "go";
  }
  if (screen === "clear") return "go";
  if (screen === "blank") return now - loadedAt < BLANK_MS ? "watch" : "go";

  // A loaded Clerk keeps renewing its session token, so those calls say nothing about loading.
  const needed = calls.filter((call) => LOAD_CALL.test(call.key) || TICKET_CALL.test(call.key));
  const open = needed.some((call) => !call.end);
  const lastMove = needed.reduce((at, call) => Math.max(at, call.endedAt ?? call.startedAt), loadedAt);
  const evidence = evidenceOn(screen, calls, now, reloaded || state.clerkLoaded);
  if (evidence) {
    if (now - heldSince >= CLERK_CAP_MS) return "give-up";
    if (evidence === "failed" && !open && !reloaded && now - lastMove >= RELOAD_AFTER_MS) return "reload";
    return "wait";
  }
  if (screen === "refused") return "go";
  if (now - heldSince >= (state.stalled ? CLERK_CAP_MS : HEALTHY_CAP_MS)) return "go";
  if (open) return "watch";
  if (screen === "starting") return now - lastMove < START_JITTER_MS ? "watch" : "go";
  return now - Math.max(lastMove, screenSince) < QUIET_MS ? "watch" : "go";
}

/** How a wait ended. `signed-out` is where it was left: the spec judges that landing (NEO-583). */
export type Outcome = "loaded" | "signed-out" | "stuck" | "reload-failed" | "blank" | "unread" | "gave-up";

/** The annotation's and the warning's text. No host, query, id or account; scrubbed like every wire-log line. */
export function stallNote(stall: {
  path: string;
  seconds: number;
  evidence: Evidence;
  reloaded: boolean;
  /** The one reload was for a landing on the sign-in form. */
  landed?: boolean;
  outcome: Outcome;
}): string {
  const cause = stall.evidence === "failed" ? "a Clerk request failed" : "a Clerk request went unanswered";
  const end = {
    loaded: "Clerk then loaded",
    "signed-out": "the page then went to the sign-in form",
    stuck: "Clerk then answered, and the page stayed where it was",
    "reload-failed": "the one reload failed, so the page never recovered",
    blank: "the page then left its sign-in check, with nothing on it yet",
    unread: "the page then showed nothing that could be read",
    "gave-up": "Clerk never loaded",
  }[stall.outcome];
  const again = stall.landed
    ? "clerk-js gave up asking who was signed in, so the app went to the sign-in form, and the page was opened once more; "
    : stall.reloaded
      ? "the page was reloaded once; "
      : "";
  const text = `waited ${stall.seconds.toFixed(1)} s for Clerk on ${stall.path}: ${cause}; ${again}${end}`;
  return wireLine(text, runLiterals());
}

/** The cap's error: Clerk by name, so nobody reads it as the app's or the spec's. */
export function stallError(note: string): Error {
  const text =
    `Clerk (the sign-in service) is not answering, so the page never got past its sign-in check: ${note}. ` +
    `Not the app and not this spec (NEO-584); client-wire.log lists the Clerk requests.`;
  return new Error(wireLine(text, runLiterals()));
}

/** This file's own frames off an error's stack, so the report points at the spec's line. */
export function withoutOwnFrames(error: unknown): unknown {
  if (error instanceof Error && error.stack) {
    error.stack = error.stack
      .split("\n")
      .filter((line) => !/^\s+at .*[\\/]clerk-stall\.ts:/.test(line))
      .join("\n");
  }
  return error;
}

const SIGN_IN_HOP = "/testing/sign-in";
const SIGN_IN_FORM = "/signin";
/** The hop's end states (app/testing/sign-in/page.tsx): it will not go on by itself. */
const HOP_REFUSED = /^\[testing\] (Error: |Unexpected sign-in status|Testing mode is not enabled)/;
/** The hop past its start: Clerk has loaded, and it is asking for its tokens or signing in. */
const HOP_SIGNING_IN = /^\[testing\] (?!Initializing|Loading)/;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function pathname(page: Page): string {
  try {
    return new URL(page.url()).pathname;
  } catch {
    return "";
  }
}

/** Reads the page as a person would: by the text on it. */
async function look(page: Page): Promise<Screen> {
  const anything = () => page.getByText(/\S/).filter({ visible: true }).first().isVisible();
  if (pathname(page) === SIGN_IN_HOP) {
    if (await page.getByText(HOP_REFUSED).first().isVisible()) return "refused";
    if (await page.getByText(HOP_SIGNING_IN).first().isVisible()) return "signing-in";
    return (await anything()) ? "starting" : "blank";
  }
  // ProtectedLayout's and the landing page's wait on Clerk; nothing else in the app says exactly this.
  if (await page.getByText("Loading...", { exact: true }).first().isVisible()) return "gate";
  return (await anything()) ? "clear" : "blank";
}

/** `look`, or null when the page would not be read (navigating, closed) or did not answer in LOOK_MS. */
async function lookOrNull(page: Page): Promise<Screen | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), LOOK_MS);
  });
  try {
    return await Promise.race([look(page).catch(() => null), late]);
  } finally {
    clearTimeout(timer);
  }
}

/** One page's current document. `loading` while a goto or reload is being held: outside it nothing is recorded. */
type Tracked = {
  calls: ClerkCall[];
  byRequest: Map<Request, ClerkCall>;
  leaving: boolean;
  loading: boolean;
  /** When the current document was committed: a page may reload itself while it is held. */
  committedAt: number;
  /** When the current document went to the sign-in form; undefined while it is elsewhere. */
  onFormSince?: number;
  turn: number;
};

/**
 * Installs the wait on every page of the context, now and later. `testInfo`
 * takes the annotations.
 */
export function recoverFromClerkStalls(context: BrowserContext, testInfo: Pick<TestInfo, "annotations">): void {
  const tracked = new Map<Page, Tracked>();
  const forget = (t: Tracked) => {
    t.calls = [];
    t.byRequest.clear();
  };

  context.on("request", (request) => {
    const page = pageOf(request);
    const t = page && tracked.get(page);
    if (!page || !t?.loading) return;
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) {
      // A new document. The browser reports nothing more for the old one's requests.
      t.leaving = true;
      forget(t);
    }
    if (!isClerkApi(request.url())) return;
    const call: ClerkCall = { key: `${request.method()} ${new URL(request.url()).pathname}`, startedAt: Date.now() };
    t.calls.push(call);
    t.byRequest.set(request, call);
  });
  const end = (request: Request, how: ClerkCall["end"]) => {
    for (const t of tracked.values()) {
      const call = t.byRequest.get(request);
      if (!call || call.end) continue;
      call.end = how;
      call.endedAt = Date.now();
    }
  };
  context.on("response", (response) => {
    for (const t of tracked.values()) {
      const call = t.byRequest.get(response.request());
      if (call) call.respondedAt = Date.now();
    }
    if (response.status() >= 500) end(response.request(), "failed");
  });
  context.on("requestfinished", (request) => end(request, "answered"));
  context.on("requestfailed", (request) =>
    end(request, request.failure()?.errorText === "net::ERR_ABORTED" ? "aborted" : "failed"),
  );

  const watch = (page: Page) => {
    if (tracked.has(page)) return;
    const t: Tracked = { calls: [], byRequest: new Map(), leaving: false, loading: false, committedAt: 0, turn: 0 };
    tracked.set(page, t);
    page.on("framenavigated", (frame) => {
      if (frame !== page.mainFrame()) return;
      t.onFormSince = pathname(page) === SIGN_IN_FORM ? (t.onFormSince ?? Date.now()) : undefined;
      // The commit after a navigation request: what the old document sent meanwhile goes too.
      if (!t.leaving) return;
      t.leaving = false;
      t.committedAt = Date.now();
      forget(t);
    });
    page.on("close", () => tracked.delete(page));

    const goto = page.goto.bind(page);
    const reload = page.reload.bind(page);
    const load = async <T>(asked: string, open: () => Promise<T>): Promise<T> => {
      const turn = ++t.turn;
      t.loading = true;
      try {
        const result = await open();
        await hold(page, t, turn, { reload, openAgain: (options) => goto(asked, options) }, testInfo);
        return result;
      } catch (error) {
        throw withoutOwnFrames(error);
      } finally {
        // A later load on the same page owns the record now.
        if (t.turn === turn) {
          t.loading = false;
          forget(t);
        }
      }
    };
    page.goto = (url, options) => load(url, () => goto(url, options));
    page.reload = (options) => load(page.url(), () => reload(options));
  };
  for (const page of context.pages()) watch(page);
  context.on("page", watch);
}

/** The wait itself, after a load returned. Ends at once when the page closes or is sent elsewhere. */
async function hold(
  page: Page,
  t: Tracked,
  turn: number,
  the: { reload: Page["reload"]; openAgain: (options: Parameters<Page["goto"]>[1]) => ReturnType<Page["goto"]> },
  testInfo: Pick<TestInfo, "annotations">,
): Promise<void> {
  if (!/^https?:/.test(page.url())) return;
  const heldSince = Date.now();
  let loadedAt = heldSince;
  const startedOnForm = pathname(page) === SIGN_IN_FORM;
  let reloaded = false;
  let landed = false;
  let clerkLoaded = false;
  let evidence: Evidence = null; // the first one seen: what started the wait
  let shown: Screen | null = null;
  let screenSince = heldSince;
  let unreadSince: number | null = null;
  const path = maskedPath(page.url());
  const note = (outcome: Outcome) => {
    const text = stallNote({ path, seconds: (Date.now() - heldSince) / 1000, evidence, reloaded, landed, outcome });
    testInfo.annotations.push({ type: "clerk-stall", description: text });
    console.warn(`clerk-stall: ${text}`);
    return text;
  };

  for (;;) {
    const lookedAt = Date.now();
    const screen = await lookOrNull(page);
    // Closed, or sent elsewhere by the spec.
    if (page.isClosed() || t.turn !== turn) return;
    const now = Date.now();
    if (screen === null) {
      // Navigating under the look, or a renderer that does not answer.
      unreadSince ??= lookedAt;
      const cap = evidence ? CLERK_CAP_MS : HEALTHY_CAP_MS;
      if (now - unreadSince >= LOOK_MS || now - heldSince >= cap) {
        if (evidence) note("unread");
        return;
      }
      await sleep(50);
      continue;
    }
    unreadSince = null;
    if (screen !== shown) {
      shown = screen;
      screenSince = now;
    }
    if (screen === "signing-in") clerkLoaded = true;
    loadedAt = Math.max(loadedAt, t.committedAt);
    evidence ??= evidenceOn(screen, t.calls, now, reloaded || clerkLoaded);
    const sentToSignIn = !startedOnForm && pathname(page) === SIGN_IN_FORM;
    const next = decide({
      screen,
      calls: t.calls,
      now,
      heldSince,
      loadedAt,
      screenSince,
      reloaded,
      clerkLoaded,
      stalled: evidence !== null,
      landedAt: sentToSignIn ? (t.onFormSince ?? now) : undefined,
    });
    if (next === "give-up") throw stallError(note("gave-up"));
    if (next === "go") {
      if (!evidence) return;
      if (sentToSignIn) note("signed-out");
      else if (screen === "blank") note("blank");
      else note(screen === "clear" ? "loaded" : "stuck");
      return;
    }
    if (next === "reload") {
      const left = Math.max(1, CLERK_CAP_MS - (now - heldSince));
      landed = sentToSignIn;
      const again = landed ? the.openAgain : the.reload;
      const ok = await again({ waitUntil: "domcontentloaded", timeout: left }).then(
        () => true,
        () => false,
      );
      if (page.isClosed() || t.turn !== turn) return;
      if (!ok) {
        note("reload-failed");
        return;
      }
      reloaded = true;
      loadedAt = Date.now();
      continue;
    }
    await sleep(next === "wait" ? 250 : 50);
  }
}
