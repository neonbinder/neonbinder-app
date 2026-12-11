import { render } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import SignUpReporter from "./SignUpReporter";

const record = vi.fn(() => Promise.resolve(null));
let auth = { isAuthenticated: true };
let clerk: { isLoaded: boolean; isSignedIn: boolean; user: { createdAt: Date | number | null } | null };

vi.mock("convex/react", () => ({
  useConvexAuth: () => auth,
  useMutation: () => record,
}));
vi.mock("@clerk/clerk-react", () => ({ useUser: () => clerk }));
vi.mock("@/convex/_generated/api", () => ({ api: { usageEvents: { record: "usageEvents:record" } } }));

const HOUR = 60 * 60 * 1000;

beforeEach(() => {
  record.mockClear();
  auth = { isAuthenticated: true };
  clerk = { isLoaded: true, isSignedIn: true, user: { createdAt: new Date(Date.now() - HOUR) } };
});

describe("SignUpReporter (NEO-787)", () => {
  test("reports one sign_up for an account under 24 hours old, once per page load", () => {
    const { rerender } = render(<SignUpReporter />);
    rerender(<SignUpReporter />);
    expect(record).toHaveBeenCalledTimes(1);
    expect(record).toHaveBeenCalledWith({ event: "sign_up" });
  });

  test("reports nothing for an older account", () => {
    clerk.user = { createdAt: new Date(Date.now() - 25 * HOUR) };
    render(<SignUpReporter />);
    expect(record).not.toHaveBeenCalled();
  });

  test("reports nothing when signed out or before Convex is authenticated", () => {
    clerk = { isLoaded: true, isSignedIn: false, user: null };
    render(<SignUpReporter />);
    auth = { isAuthenticated: false };
    clerk = { isLoaded: true, isSignedIn: true, user: { createdAt: new Date() } };
    render(<SignUpReporter />);
    expect(record).not.toHaveBeenCalled();
  });

  test("a failed report never reaches the page", () => {
    record.mockImplementationOnce(() => Promise.reject(new Error("down")));
    expect(() => render(<SignUpReporter />)).not.toThrow();
  });
});
