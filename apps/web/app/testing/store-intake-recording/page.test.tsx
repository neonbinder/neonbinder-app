/**
 * NEO-939 — the hop a spec uses to store a pair's recorded model answers
 * (`/testing/store-intake-recording`). It must call nothing on a malformed ask,
 * and print the file prefix the spec uploads the front photo under.
 */

import { render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import TestingStoreIntakeRecordingPage from "./page";

const mocks = vi.hoisted(() => ({ authed: true, store: vi.fn() }));

vi.mock("@/convex/_generated/api", () => ({
  api: { testing: { storeMyTestIntakeRecording: "testing:storeMyTestIntakeRecording" } },
}));

vi.mock("convex/react", () => ({
  useConvexAuth: () => ({ isAuthenticated: mocks.authed, isLoading: false }),
  useAction: () => mocks.store,
}));

const open = (query: string) =>
  render(
    <MemoryRouter initialEntries={[`/testing/store-intake-recording${query}`]}>
      <TestingStoreIntakeRecordingPage />
    </MemoryRouter>,
  );

const status = () => screen.getByRole("status").textContent ?? "";

beforeEach(() => {
  vi.stubEnv("VITE_CLERK_TESTING_ENABLED", "true");
  mocks.authed = true;
  mocks.store.mockReset().mockResolvedValue({ filePrefix: "nb-recording~abc123~" });
});

afterEach(() => vi.unstubAllEnvs());

describe("/testing/store-intake-recording", () => {
  it("stores the recording once and prints the file prefix", async () => {
    const recording = { read: { names: ["Test Player"], border: Array(12).fill(0) } };
    open(`?recording=${encodeURIComponent(JSON.stringify(recording))}`);

    await waitFor(() => expect(status()).toContain("File prefix: nb-recording~abc123~"));
    expect(mocks.store).toHaveBeenCalledTimes(1);
    expect(mocks.store).toHaveBeenCalledWith({ recording });
  });

  it.each([
    ["", "Missing ?recording= parameter."],
    ["?recording=%7Bnope", "?recording= is not valid JSON."],
    ["?recording=%5B1%5D", "?recording= wants a JSON object."],
  ])("calls nothing for %j", async (query, line) => {
    open(query);

    await waitFor(() => expect(status()).toContain(line));
    expect(mocks.store).not.toHaveBeenCalled();
  });

  it("shows the action's refusal", async () => {
    mocks.store.mockRejectedValue(new Error("Test recordings are not enabled on this deployment"));
    open(`?recording=${encodeURIComponent("{}")}`);

    await waitFor(() => expect(status()).toContain("Error: Test recordings are not enabled"));
  });

  it("does nothing outside testing mode", async () => {
    vi.stubEnv("VITE_CLERK_TESTING_ENABLED", "false");
    open("?recording=%7B%7D");

    await waitFor(() => expect(status()).toContain("Testing mode is not enabled"));
    expect(mocks.store).not.toHaveBeenCalled();
  });
});
