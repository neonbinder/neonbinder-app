/**
 * NEO-831 — `/s/<token>`: a sticker's short link hops (replace) to its seller's
 * sale page; every miss reads "No longer for sale".
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation, useNavigationType } from "react-router";
import { stackStorageKey } from "@/app/u/[username]/sale/useSaleStack";
import StickerLinkPage from "./page";

const state = vi.hoisted(() => ({ owner: undefined as unknown, asked: [] as unknown[] }));
vi.mock("convex/react", () => ({
  useQuery: (_ref: unknown, args: unknown) => {
    state.asked.push(args);
    return args === "skip" ? undefined : state.owner;
  },
}));

const TOKEN = "AAAAAAAAAAAA";

function Where() {
  const loc = useLocation();
  return (
    <p data-testid="where" data-nav={useNavigationType()}>
      {`${loc.pathname}${loc.search}`}
    </p>
  );
}

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/s/:token" element={<StickerLinkPage />} />
        <Route path="/u/:username/sale" element={<p>the sale page</p>} />
      </Routes>
      <Where />
    </MemoryRouter>,
  );
}

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  state.asked = [];
  localStorage.clear();
});

describe("/s/:token", () => {
  it("replaces itself with the owner's sale page, carrying the token", () => {
    state.owner = { username: "ace" };
    renderAt(`/s/${TOKEN}`);
    expect(screen.getByTestId("where").textContent).toBe(`/u/ace/sale?sku=${TOKEN}`);
    expect(screen.getByTestId("where").getAttribute("data-nav")).toBe("REPLACE");
  });

  it("waits quietly while the owner loads", () => {
    state.owner = undefined;
    renderAt(`/s/${TOKEN}`);
    expect(screen.getByTestId("where").textContent).toBe(`/s/${TOKEN}`);
    expect(screen.queryByText("No longer for sale")).toBeNull();
    expect(document.title).toBe("Your stack");
  });

  it("reads No longer for sale for an unknown token", () => {
    state.owner = null;
    renderAt(`/s/${TOKEN}`);
    expect(screen.getByRole("heading", { name: "No longer for sale" })).toBeTruthy();
    expect(screen.getByTestId("where").textContent).toBe(`/s/${TOKEN}`);
    expect(document.title).toBe("No longer for sale");
  });

  it("reads the same for a malformed token, without asking the server", () => {
    state.owner = { username: "ace" };
    renderAt("/s/not-a-token");
    expect(screen.getByRole("heading", { name: "No longer for sale" })).toBeTruthy();
    expect(state.asked.every((a) => a === "skip")).toBe(true);
  });
});

// NEO-831 (collector C7): a miss is no dead end for a buyer who is holding a stack.
describe("/s/:token that no longer resolves, with a stack in hand", () => {
  const put = (name: string, rows: unknown[]) =>
    localStorage.setItem(stackStorageKey(name), JSON.stringify({ cartId: "c".repeat(22), changedCents: null, receipt: null, rows }));

  it("offers nothing more when the buyer holds no stack, or an empty one", () => {
    state.owner = null;
    put("ace", []);
    renderAt(`/s/${TOKEN}`);
    expect(screen.getByRole("heading", { name: "No longer for sale" })).toBeTruthy();
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("links back to the buyer's stack when one exists, for an unknown or a malformed token", () => {
    state.owner = null;
    put("ace", [{ kind: "sticker", token: "BBBBBBBBBBBB", quantity: 1, addedAt: 1 }]);
    renderAt(`/s/${TOKEN}`);
    expect(screen.getByRole("link", { name: "Back to your stack" }).getAttribute("href")).toBe("/u/ace/sale");
    cleanup();
    renderAt("/s/not-a-token");
    expect(screen.getByRole("link", { name: "Back to your stack" })).toBeTruthy();
  });
});
