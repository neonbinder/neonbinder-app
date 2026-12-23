/**
 * NEO-780 — `/catalog/set-builder?set=<id>`: a bare set id is resolved to its
 * chain and the URL rewritten (replace) to the full drill the cascade restores;
 * anything that is not a set opens the Set Builder as without the param.
 */

import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const query = vi.fn();
  return { query, client: { query } };
});

vi.mock("convex/react", () => ({ useConvex: () => mocks.client }));
vi.mock("../../convex/_generated/api", () => ({
  api: { selectorOptions: { getAncestorChain: "selectorOptions:getAncestorChain" } },
}));

import SetDeepLinkResolver, { ANNOUNCE_DELAY_MS, bareSetParam } from "./SetDeepLinkResolver";

const row = (_id: string, level: string) => ({ _id, level, value: _id });
const CHAIN = [row("sp", "sport"), row("yr", "year"), row("br", "manufacturer"), row("set1", "setName")];

function Where() {
  const { search } = useLocation();
  return <span aria-label="where">{search}</span>;
}

function draw(search: string, onResult?: (found: boolean) => void) {
  const params = new URLSearchParams(search);
  return render(
    <MemoryRouter initialEntries={[`/catalog/set-builder${search}`]}>
      {/* The page owns the live region and mounts it before the resolver's line. */}
      <div role="status">
        <SetDeepLinkResolver setId={params.get("set")!} onResult={onResult} />
      </div>
      <Where />
    </MemoryRouter>,
  );
}

const where = () => screen.getByLabelText("where").textContent;

beforeEach(() => {
  mocks.query.mockReset();
});
afterEach(cleanup);

describe("bareSetParam", () => {
  it("is the set id when nothing of the drill sits above it", () => {
    expect(bareSetParam(new URLSearchParams("set=abc"))).toBe("abc");
    expect(bareSetParam(new URLSearchParams("set=abc&tidy=first"))).toBe("abc");
  });
  it("is null with a sport (a full drill), or no set", () => {
    expect(bareSetParam(new URLSearchParams("sport=sp&year=yr&brand=br&set=abc"))).toBeNull();
    expect(bareSetParam(new URLSearchParams(""))).toBeNull();
    expect(bareSetParam(new URLSearchParams("set=%20"))).toBeNull();
  });
});

describe("the set deep link", () => {
  it("rewrites the URL to the set's whole chain, sport to set", async () => {
    mocks.query.mockResolvedValue(CHAIN);
    draw("?set=set1");
    // The live region is there first and empty; the line is added to it.
    expect(screen.getByRole("status").textContent).toBe("");
    expect(await screen.findByText("Pulling up that set…", {}, { timeout: ANNOUNCE_DELAY_MS * 10 })).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe("Pulling up that set…");
    await waitFor(() => expect(where()).toBe("?sport=sp&year=yr&brand=br&set=set1"));
    expect(mocks.query).toHaveBeenCalledWith("selectorOptions:getAncestorChain", { id: "set1" });
  });

  it("keeps other params where they are", async () => {
    mocks.query.mockResolvedValue(CHAIN);
    draw("?set=set1&tidy=first");
    await waitFor(() => expect(where()).toBe("?sport=sp&year=yr&brand=br&set=set1&tidy=first"));
  });

  it("drops the param when the id is not a set (a year row)", async () => {
    mocks.query.mockResolvedValue(CHAIN.slice(0, 2).map((r, i) => (i === 1 ? { ...r, _id: "set1" } : r)));
    draw("?set=set1");
    await waitFor(() => expect(where()).toBe(""));
  });

  it("drops the param when nothing is there", async () => {
    mocks.query.mockResolvedValue([]);
    const onResult = vi.fn();
    draw("?set=set1", onResult);
    await waitFor(() => expect(where()).toBe(""));
    expect(onResult).toHaveBeenCalledWith(false);
  });

  it("reports a found set to the page", async () => {
    mocks.query.mockResolvedValue(CHAIN);
    const onResult = vi.fn();
    draw("?set=set1", onResult);
    await waitFor(() => expect(onResult).toHaveBeenCalledWith(true));
    expect(onResult).toHaveBeenCalledTimes(1);
  });

  it("drops the param when the read throws (not an id at all)", async () => {
    mocks.query.mockRejectedValue(new Error("ArgumentValidationError"));
    const onResult = vi.fn();
    draw("?set=nonsense", onResult);
    await waitFor(() => expect(where()).toBe(""));
    expect(onResult).toHaveBeenCalledWith(false);
  });
});
