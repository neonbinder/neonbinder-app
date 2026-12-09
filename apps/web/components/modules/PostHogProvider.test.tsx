import { render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ph = vi.hoisted(() => ({ init: vi.fn(), register: vi.fn(), capture: vi.fn() }));
vi.mock("posthog-js", () => ({ default: ph }));
vi.mock("posthog-js/react", () => ({ PostHogProvider: ({ children }: { children: unknown }) => children }));

import { PostHogProvider } from "./PostHogProvider";

const RETURN = "https://app.example/profile/ebay?code=v%5E1.1%23SECRET&state=NONCE123";
const pageview = () => ({ event: "$pageview", properties: { $current_url: RETURN } });

type Hook = (e: unknown) => unknown;
function hooks(options: { before_send?: Hook | Hook[] }): Hook[] {
  const b = options.before_send;
  return Array.isArray(b) ? b : b ? [b] : [];
}
const runAll = (list: Hook[], event: unknown) => list.reduce<unknown>((e, fn) => (e === null ? null : fn(e)), event);

beforeEach(() => {
  ph.init.mockClear();
  vi.stubEnv("VITE_POSTHOG_KEY", "phc_test");
});
afterEach(() => vi.unstubAllEnvs());

describe("PostHog init scrubs the eBay return's code and state (NEO-415)", () => {
  it("the normal init's before_send redacts them", () => {
    vi.stubEnv("VITE_CLERK_TESTING_ENABLED", "");
    render(<PostHogProvider>x</PostHogProvider>);
    const options = ph.init.mock.calls[0][1];
    const out = JSON.stringify(runAll(hooks(options), pageview()));
    expect(out).not.toContain("SECRET");
    expect(out).not.toContain("NONCE123");
    expect(out).toContain("code=<redacted>");
  });

  it("before_send also redacts a clicked photo's bearer token off autocapture (NEO-434)", () => {
    vi.stubEnv("VITE_CLERK_TESTING_ENABLED", "");
    render(<PostHogProvider>x</PostHogProvider>);
    const token = "0123456789abcdef0123456789abcdef";
    const event = {
      event: "$autocapture",
      properties: {
        $elements: [{ tag_name: "img", attr__src: `https://x.convex.site/copy-photo/${token}/thumb` }],
        $elements_chain: `img:attr__src="https://x.convex.site/copy-photo/${token}/thumb"`,
        token: "project-key-stays",
      },
    };
    const out = JSON.stringify(runAll(hooks(ph.init.mock.calls[0][1]), event));
    expect(out).not.toContain(token);
    expect(out).toContain("copy-photo/<redacted>/thumb");
    expect(out).toContain("project-key-stays");
  });

  it("before_send redacts a clicked scan page link's token off autocapture (NEO-764)", () => {
    vi.stubEnv("VITE_CLERK_TESTING_ENABLED", "");
    render(<PostHogProvider>x</PostHogProvider>);
    const token = "Ab3_-Zq9Xw1Yt5Ur7Io2Pl";
    const event = {
      event: "$autocapture",
      properties: {
        $elements: [{ tag_name: "a", attr__href: `/track/${token}` }],
        $elements_chain: `a:attr__href="/track/${token}"nth-child="2"nth-of-type="1";body:nth-child="2"`,
        token: "project-key-stays",
      },
    };
    const out = JSON.stringify(runAll(hooks(ph.init.mock.calls[0][1]), event));
    expect(out).not.toContain(token);
    expect(out).toContain("/track/<redacted>");
    expect(out).toContain("project-key-stays");
  });

  it("session recording blocks a scan page link (NEO-764)", () => {
    vi.stubEnv("VITE_CLERK_TESTING_ENABLED", "");
    render(<PostHogProvider>x</PostHogProvider>);
    expect(ph.init.mock.calls[0][1].session_recording).toEqual({ blockSelector: 'a[href*="/track/"]' });
  });

  describe("a buyer's scan page (NEO-764)", () => {
    const at = (path: string) => window.history.pushState({}, "", path);
    afterEach(() => at("/"));

    it.each(["/track/Ab3_-Zq9Xw1Yt5Ur7Io2Pl", "/TRACK/Ab3_-Zq9Xw1Yt5Ur7Io2Pl"])(
      "%s starts with no session recording and memory-only persistence",
      (path) => {
        vi.stubEnv("VITE_CLERK_TESTING_ENABLED", "");
        at(path);
        render(<PostHogProvider>x</PostHogProvider>);
        const options = ph.init.mock.calls[0][1];
        expect(options.disable_session_recording).toBe(true);
        expect(options.persistence).toBe("memory");
      },
    );

    it.each(["/", "/dashboard", "/u/someone", "/tracking/x", "/print/track/x"])(
      "%s keeps recording and the default persistence",
      (path) => {
        vi.stubEnv("VITE_CLERK_TESTING_ENABLED", "");
        at(path);
        render(<PostHogProvider>x</PostHogProvider>);
        const options = ph.init.mock.calls[0][1];
        expect(options.disable_session_recording).toBeUndefined();
        expect(options.persistence).toBeUndefined();
      },
    );
  });

  it("under E2E, the diagnostic filter is kept AND the scrub runs on events it lets through", () => {
    vi.stubEnv("VITE_CLERK_TESTING_ENABLED", "true");
    render(<PostHogProvider>x</PostHogProvider>);
    const list = hooks(ph.init.mock.calls[0][1]);
    expect(list.length).toBeGreaterThanOrEqual(2);
    // The filter still drops everything that is not a named diagnostic event.
    expect(runAll(list, pageview())).toBeNull();
    // A diagnostic event passes and has the OAuth values redacted.
    const out = JSON.stringify(runAll(list, { event: "e2e_page_start", properties: { path: RETURN } }));
    expect(out).toContain("e2e_page_start");
    expect(out).not.toContain("SECRET");
    expect(out).not.toContain("NONCE123");
  });

  it("does nothing without a key", () => {
    vi.stubEnv("VITE_POSTHOG_KEY", "");
    vi.spyOn(console, "warn").mockImplementation(() => {});
    render(<PostHogProvider>x</PostHogProvider>);
    expect(ph.init).not.toHaveBeenCalled();
  });
});
