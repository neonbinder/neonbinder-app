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
 * What it does: `page.goto` and `page.reload` on every page of the context
 * return as before, except while the page is on that gate. Then:
 *
 * - Clerk is answering: they return as soon as the gate goes, which is what the
 *   spec's next assertion waits for anyway. If the gate stays up although every
 *   Clerk request was answered, that is the app's bug: they return at once and
 *   the spec fails at its normal budget.
 * - Clerk is demonstrably not answering (one of this load's own requests to it
 *   has had no answer for over 3 s, or came back 5xx or failed): they wait for the gate to go, for up to CLERK_CAP_MS. If
 *   Clerk's error left the page stuck with nothing more in flight, the page is
 *   reloaded once. At the cap they throw, naming Clerk.
 *
 * What it never does: sign in again (the one reload repeats the load the spec
 * asked for), or wait on a page that has left the gate. A page that landed on
 * the sign-in form is signed out as far as this file knows, whatever Clerk did
 * (NEO-583: waiting there would hide a real sign-out bug).
 *
 * Every wait on evidence is a `clerk-stall` annotation on the test and a warning
 * in the log, so stalls stay countable.
 *
 * Detection reads request events only. A route (`page.route`) would turn the
 * browser's HTTP cache off for the whole suite.
 */
import type { BrowserContext, Page, Request, TestInfo } from "@playwright/test";
import { CLERK_SLOW_MS, isClerkApi, maskedPath, pageOf } from "./wire-log";

/** The longest a load waits, and only while Clerk is demonstrably not answering (Jason, 2026-12-23, NEO-584). */
export const CLERK_CAP_MS = 60_000;
/** After Clerk's last error, how long its own retries get before the one reload. */
export const RELOAD_AFTER_MS = 3_000;
/** The gate up with no Clerk request in flight for this long: Clerk has nothing left to answer. */
export const QUIET_MS = 500;
/** How long the sign-in hop may take between Clerk requests (its own jitter and token call): the suite's UX budget. */
export const HANDSHAKE_MS = 7_000;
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
};

/** What the page shows: past the gate, nothing yet, the gate, the sign-in hop at work, or the hop's refusal. */
export type Screen = "clear" | "blank" | "gate" | "signing-in" | "refused";

export type Evidence = "unanswered" | "failed" | null;

/**
 * Whether Clerk is the one stalling, from this load's own requests to it. A late
 * answer ends "unanswered". It does not end "failed" before the reload: clerk-js
 * can ask again, be answered, and still never load after one 500 (seen with
 * /v1/dev_browser). After the reload it does, so what is still stuck is the app's.
 */
export function clerkEvidence(calls: readonly ClerkCall[], now: number, reloaded = false): Evidence {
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
  return kinds.length > 0 || (failed && !reloaded) ? "failed" : null;
}

/** Clerk's calls for a session it already has (`/v1/client/sessions/<id>/tokens`, `touch`). */
const SESSION_CALL = / \/v1\/client\/sessions\//;

export type Decision = "go" | "watch" | "wait" | "reload" | "give-up";

/**
 * go: return to the spec. watch: healthy so far, look again. wait: Clerk is
 * stalling, look again. reload: the one reload. give-up: the cap passed.
 */
export function decide(state: {
  screen: Screen;
  calls: readonly ClerkCall[];
  now: number;
  /** When the spec's own load returned: the cap runs from here. */
  heldSince: number;
  /** When the current document's load returned (the reload's, after one). */
  loadedAt: number;
  reloaded: boolean;
}): Decision {
  const { screen, calls, now, heldSince, loadedAt, reloaded } = state;
  if (screen === "clear") return "go";
  if (screen === "blank") return now - loadedAt < BLANK_MS ? "watch" : "go";

  // A loaded Clerk keeps renewing its session token, so those calls say nothing about loading.
  const loading = calls.filter((call) => !SESSION_CALL.test(call.key));
  const open = loading.some((call) => !call.end);
  const lastMove = loading.reduce((at, call) => Math.max(at, call.endedAt ?? call.startedAt), loadedAt);
  const evidence = clerkEvidence(calls, now, reloaded);
  if (evidence) {
    if (now - heldSince >= CLERK_CAP_MS) return "give-up";
    // The hop goes quiet between Clerk requests while it is still working.
    const patience = screen === "signing-in" ? HANDSHAKE_MS : RELOAD_AFTER_MS;
    if (evidence === "failed" && !open && !reloaded && now - lastMove >= patience) return "reload";
    return "wait";
  }
  if (screen === "refused") return "go";
  if (open) return "watch";
  if (screen === "signing-in") return now - loadedAt < HANDSHAKE_MS ? "watch" : "go";
  return now - lastMove < QUIET_MS ? "watch" : "go";
}

/** How a wait ended. `signed-out` is only reported: the spec judges that landing (NEO-583). */
export type Outcome = "loaded" | "signed-out" | "stuck" | "gave-up";

/** The annotation's and the warning's text. No host, query, id or account. */
export function stallNote(stall: {
  path: string;
  seconds: number;
  evidence: Evidence;
  reloaded: boolean;
  outcome: Outcome;
}): string {
  const cause = stall.evidence === "failed" ? "a Clerk request failed" : "a Clerk request went unanswered";
  const end = {
    loaded: "Clerk then loaded",
    "signed-out": "Clerk then loaded with no one signed in, and the page went to the sign-in form",
    stuck: "Clerk then answered, and the page stayed where it was",
    "gave-up": "Clerk never loaded",
  }[stall.outcome];
  return `waited ${stall.seconds.toFixed(1)} s for Clerk on ${stall.path}: ${cause}; ${stall.reloaded ? "the page was reloaded once; " : ""}${end}`;
}

/** The cap's error: Clerk by name, so nobody reads it as the app's or the spec's. */
export function stallError(note: string): Error {
  return new Error(
    `Clerk (the sign-in service) is not answering, so the page never got past its sign-in check: ${note}. ` +
      `Not the app and not this spec (NEO-584); client-wire.log lists the Clerk requests.`,
  );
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
  if (pathname(page) === SIGN_IN_HOP) {
    return (await page.getByText(HOP_REFUSED).first().isVisible()) ? "refused" : "signing-in";
  }
  // ProtectedLayout's and the landing page's wait on Clerk; nothing else in the app says exactly this.
  if (await page.getByText("Loading...", { exact: true }).first().isVisible()) return "gate";
  return (await page.getByText(/\S/).filter({ visible: true }).first().isVisible()) ? "clear" : "blank";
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
      // The commit after a navigation request: what the old document sent meanwhile goes too.
      if (frame !== page.mainFrame() || !t.leaving) return;
      t.leaving = false;
      t.committedAt = Date.now();
      forget(t);
    });
    page.on("close", () => tracked.delete(page));

    const goto = page.goto.bind(page);
    const reload = page.reload.bind(page);
    const load = async <T>(open: () => Promise<T>): Promise<T> => {
      const turn = ++t.turn;
      t.loading = true;
      try {
        const result = await open();
        await hold(page, t, turn, reload, testInfo);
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
    page.goto = (url, options) => load(() => goto(url, options));
    page.reload = (options) => load(() => reload(options));
  };
  for (const page of context.pages()) watch(page);
  context.on("page", watch);
}

/** The wait itself, after a load returned. Ends at once when the page closes or is sent elsewhere. */
async function hold(
  page: Page,
  t: Tracked,
  turn: number,
  reload: Page["reload"],
  testInfo: Pick<TestInfo, "annotations">,
): Promise<void> {
  if (!/^https?:/.test(page.url())) return;
  const heldSince = Date.now();
  let loadedAt = heldSince;
  let reloaded = false;
  let evidence: Evidence = null; // the first one seen: what started the wait
  const path = maskedPath(page.url());
  const note = (outcome: Outcome) => {
    const text = stallNote({ path, seconds: (Date.now() - heldSince) / 1000, evidence, reloaded, outcome });
    testInfo.annotations.push({ type: "clerk-stall", description: text });
    console.warn(`clerk-stall: ${text}`);
    return text;
  };

  for (;;) {
    const screen = await lookOrNull(page);
    // Closed, sent elsewhere by the spec, navigating under the look, or a hung renderer.
    if (page.isClosed() || t.turn !== turn) return;
    if (screen === null && Date.now() - loadedAt >= LOOK_MS) return;
    const now = Date.now();
    loadedAt = Math.max(loadedAt, t.committedAt);
    const next = screen === null ? "watch" : decide({ screen, calls: t.calls, now, heldSince, loadedAt, reloaded });
    if (next === "wait" || next === "reload" || next === "give-up") evidence ??= clerkEvidence(t.calls, now, reloaded);
    if (next === "give-up") throw stallError(note("gave-up"));
    if (next === "go") {
      const through = screen === "clear" || screen === "blank";
      if (evidence) note(!through ? "stuck" : pathname(page) === SIGN_IN_FORM ? "signed-out" : "loaded");
      return;
    }
    if (next === "reload") {
      reloaded = true;
      const left = Math.max(1, CLERK_CAP_MS - (now - heldSince));
      await reload({ waitUntil: "domcontentloaded", timeout: left }).catch(() => {});
      loadedAt = Date.now();
      continue;
    }
    await sleep(next === "wait" ? 250 : 50);
  }
}
