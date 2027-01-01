/**
 * NEO-780 — the Sets to Build page (/catalog/sets-to-build): one row per set
 * with the one link its Base calls for, "357" exact, "357+" only when the walk
 * stopped early. Its h2 is always drawn; an empty list and a failed read each
 * get one short line, and the read is still out or not for an admin gets none.
 */

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, useLocation, useNavigate } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Answer = {
  sets: Array<{ setId: string; label: string; sportLabel: string }>;
  total: number;
  capped: boolean;
  truncated: boolean;
  sports?: Array<{ sportId: string; label: string }>;
  years?: { oldest: number; newest: number; options: number[] };
};

const mocks = vi.hoisted(() => {
  const call = vi.fn();
  // The list is an action (NEO-1159) and a row's door a query: one fake answers both by ref, and fails
  // a ref sent the other way.
  const send = (method: "query" | "action") => (ref: string, args: unknown) =>
    (ref === "setsToBuild:setsToBuild") === (method === "action")
      ? call(ref, args)
      : Promise.reject(new Error(`${ref} sent as a ${method}`));
  return { admin: true, call, client: { query: send("query"), action: send("action") }, mutate: vi.fn() };
});

vi.mock("convex/react", () => ({ useConvex: () => mocks.client, useMutation: () => mocks.mutate }));
vi.mock("@/convex/_generated/api", () => ({
  api: {
    setsToBuild: {
      setsToBuild: "setsToBuild:setsToBuild",
      setsToBuildDoor: "setsToBuild:setsToBuildDoor",
      setOldestYear: "setsToBuild:setOldestYear",
    },
  },
}));
vi.mock("@/src/hooks/useIsAdmin", () => ({ useIsAdmin: () => ({ isAdmin: mocks.admin, isLoaded: true }) }));

import SetsToBuild from "./SetsToBuild";

const list = (over: Partial<Answer> = {}): Answer => ({
  sets: [
    { setId: "s1", label: "2026 Topps Chrome", sportLabel: "Baseball" },
    { setId: "s2", label: "2026 Prizm Draft Picks", sportLabel: "Football" },
  ],
  total: 2,
  capped: false,
  truncated: false,
  ...over,
});

/** The list answers `answer`; each row's door answers from `doors` (default: s1 setUp, everything else sync). */
function answer(value: Answer, doors: Record<string, "setUp" | "sync" | Error> = { s1: "setUp", s2: "sync" }) {
  mocks.call.mockImplementation((ref: string, args: { setId?: string }) => {
    if (ref === "setsToBuild:setsToBuild") return Promise.resolve(value);
    const door = doors[args.setId ?? ""] ?? "sync";
    return door instanceof Error ? Promise.reject(door) : Promise.resolve(door);
  });
}

function draw() {
  return render(
    <MemoryRouter>
      <SetsToBuild />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  mocks.admin = true;
  mocks.call.mockReset();
  mocks.mutate.mockReset();
});
afterEach(cleanup);

describe("the Sets to Build page", () => {
  it("lists each set with the sport and the one link its Base calls for", async () => {
    answer(list());
    draw();
    expect(await screen.findByRole("heading", { name: /^Sets to Build\s*,\s*2$/ })).toBeTruthy();
    expect(screen.getByText("Baseball")).toBeTruthy();
    expect(screen.getByText("Football")).toBeTruthy();

    const setUp = await screen.findByRole("link", { name: "Set up 2026 Topps Chrome" });
    expect(setUp.getAttribute("href")).toBe("/catalog/set-builder/set-up?set=s1&from=sets-to-build");
    expect(setUp.textContent).toBe("Set up");

    const sync = await screen.findByRole("link", { name: "Sync 2026 Prizm Draft Picks" });
    expect(sync.getAttribute("href")).toBe("/catalog/set-builder?set=s2");
    expect(sync.textContent).toBe("Sync");
  });

  it("reads the sport as each link's description, and keeps the link names", async () => {
    answer(list());
    draw();
    const setUp = await screen.findByRole("link", { name: "Set up 2026 Topps Chrome" });
    const sync = screen.getByRole("link", { name: "Sync 2026 Prizm Draft Picks" });
    expect(setUp.getAttribute("aria-label")).toBe("Set up 2026 Topps Chrome");
    expect(sync.getAttribute("aria-label")).toBe("Sync 2026 Prizm Draft Picks");
    expect(document.getElementById(setUp.getAttribute("aria-describedby")!)?.textContent).toBe("Baseball");
    expect(document.getElementById(sync.getAttribute("aria-describedby")!)?.textContent).toBe("Football");
  });

  it("separates the heading's label from its count for a screen reader", async () => {
    answer(list());
    draw();
    const h2 = await screen.findByRole("heading", { name: /Sets to Build/ });
    const hidden = h2.querySelector(".sr-only");
    expect(hidden?.textContent).toBe(",");
  });

  it("never puts the words Set Builder in a link's name", async () => {
    answer(list());
    draw();
    await screen.findByRole("link", { name: "Sync 2026 Prizm Draft Picks" });
    expect(screen.queryAllByRole("link", { name: /Set Builder/i })).toHaveLength(0);
  });

  it("reads the list once on mount, with no arguments, and each row's door once", async () => {
    answer(list());
    const { rerender } = draw();
    await screen.findByRole("link", { name: "Sync 2026 Prizm Draft Picks" });
    rerender(
      <MemoryRouter>
        <SetsToBuild />
      </MemoryRouter>,
    );
    expect(mocks.call).toHaveBeenCalledTimes(3);
    expect(mocks.call).toHaveBeenCalledWith("setsToBuild:setsToBuild", {});
    expect(mocks.call).toHaveBeenCalledWith("setsToBuild:setsToBuildDoor", { setId: "s1" });
    expect(mocks.call).toHaveBeenCalledWith("setsToBuild:setsToBuildDoor", { setId: "s2" });
  });

  it("shows each row's label and sport with no link until its door answers, then the link", async () => {
    let resolveDoor: (door: "setUp" | "sync") => void = () => {};
    mocks.call.mockImplementation((ref: string) =>
      ref === "setsToBuild:setsToBuild"
        ? Promise.resolve(list({ sets: [{ setId: "s1", label: "2026 Topps Chrome", sportLabel: "Baseball" }], total: 1 }))
        : new Promise((resolve) => {
            resolveDoor = resolve;
          }),
    );
    draw();
    expect(await screen.findByText("2026 Topps Chrome")).toBeTruthy();
    expect(screen.getByText("Baseball")).toBeTruthy();
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getByRole("status").textContent).toBe("Showing 1 set");
    // The row is drawn before its effect asks for the door: answer only once it has been asked.
    await waitFor(() => expect(mocks.call).toHaveBeenCalledWith("setsToBuild:setsToBuildDoor", { setId: "s1" }));
    await act(async () => resolveDoor("setUp"));
    const link = await screen.findByRole("link", { name: "Set up 2026 Topps Chrome" });
    expect(link.getAttribute("href")).toBe("/catalog/set-builder/set-up?set=s1&from=sets-to-build");
  });

  it("falls back to the Sync link for a row whose door read fails, and warns to the console", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    answer(list(), { s1: new Error("boom"), s2: "sync" });
    draw();
    const sync = await screen.findByRole("link", { name: "Sync 2026 Topps Chrome" });
    expect(sync.getAttribute("href")).toBe("/catalog/set-builder?set=s1");
    expect(screen.queryByRole("link", { name: /^Set up/ })).toBeNull();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("shows the exact total, no plus, when the list was capped but the walk finished", async () => {
    answer(list({ total: 357, capped: true }));
    draw();
    expect(await screen.findByRole("heading", { name: /^Sets to Build\s*,\s*357$/ })).toBeTruthy();
  });

  it("adds a plus only when the walk stopped early", async () => {
    answer(list({ total: 357, capped: true, truncated: true }));
    draw();
    expect(await screen.findByRole("heading", { name: /^Sets to Build\s*,\s*357\+$/ })).toBeTruthy();
  });

  it("says so in one line for an empty list, with no count", async () => {
    answer(list({ sets: [], total: 0 }));
    draw();
    expect((await screen.findByText("Nothing to build. Totally caught up.")).getAttribute("role")).toBe("status");
    expect(screen.getByRole("heading", { name: "Sets to Build" })).toBeTruthy();
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.queryByText(/Couldn/)).toBeNull();
  });

  it("draws only the heading, and an empty status region, while the read is out", () => {
    mocks.call.mockReturnValue(new Promise(() => {}));
    draw();
    expect(screen.getByRole("heading", { name: "Sets to Build" })).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe("");
    expect(screen.queryByRole("list")).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("announces the result in one always-mounted polite region, screen-reader only while sets are listed", async () => {
    answer(list());
    draw();
    const region = screen.getByRole("status");
    expect(region.textContent).toBe("");
    await waitFor(() => expect(region.textContent).toBe("Showing 2 sets"));
    // The same element the whole time, hidden from sight while rows are drawn.
    expect(screen.getByRole("status")).toBe(region);
    expect(region.className).toContain("sr-only");
  });

  it("turns the same region into the visible empty line when nothing is left to build", async () => {
    mocks.call.mockImplementation((ref: string) =>
      Promise.resolve(ref === "setsToBuild:setsToBuild" ? list({ sets: [], total: 0 }) : "sync"),
    );
    draw();
    const region = screen.getByRole("status");
    await waitFor(() => expect(region.textContent).toBe("Nothing to build. Totally caught up."));
    expect(screen.getAllByRole("status")).toHaveLength(1);
    expect(region.className).not.toContain("sr-only");
  });

  it("says the list did not load in one line, naming no marketplace, and warns to the console", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mocks.call.mockRejectedValue(new Error("boom"));
    draw();
    const line = await screen.findByText("Couldn\u2019t load the list. Refresh to try again.");
    expect(line.getAttribute("role")).toBe("status");
    expect(line.textContent).not.toMatch(/BSC|BuySportsCards|SportLots/i);
    expect(screen.queryByText(/Nothing to build/)).toBeNull();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("does not read for anyone who is not an admin", () => {
    mocks.admin = false;
    draw();
    expect(mocks.call).not.toHaveBeenCalled();
    expect(screen.getByRole("status").textContent).toBe("");
    expect(screen.queryByRole("link")).toBeNull();
  });
});

// NEO-791 — the Sport filter: `?sport=` in the URL, a re-read on change, a stale id dropped.
describe("the Sport filter (NEO-791)", () => {
  const SPORTS = [
    { sportId: "sp-bb", label: "Baseball" },
    { sportId: "sp-fb", label: "Football" },
  ];
  const BASEBALL = list({
    sets: [{ setId: "s1", label: "2026 Topps Chrome", sportLabel: "Baseball" }],
    total: 1,
    sports: SPORTS,
  });

  function Where() {
    const location = useLocation();
    return <output aria-label="where">{location.pathname + location.search}</output>;
  }
  function drawAt(url: string) {
    return render(
      <MemoryRouter initialEntries={[url]}>
        <SetsToBuild />
        <Where />
      </MemoryRouter>,
    );
  }
  // The page's polite region (the `where` output is a status role too).
  const region = () => screen.getAllByRole("status").find((el) => el.tagName === "P")!;
  const where = () => screen.getByLabelText("where").textContent;
  /** The list answers by the sport it is asked for. */
  function answerBySport(bySport: Record<string, Answer>, all: Answer) {
    mocks.call.mockImplementation((ref: string, args: { sportId?: string; setId?: string }) => {
      if (ref === "setsToBuild:setsToBuild") return Promise.resolve(args.sportId ? bySport[args.sportId] : all);
      return Promise.resolve("setUp");
    });
  }
  const select = async () => (await screen.findByRole("combobox", { name: "Sport" })) as HTMLSelectElement;
  const listReads = () => mocks.call.mock.calls.filter(([ref]) => ref === "setsToBuild:setsToBuild");

  it("offers All sports then each sport, and starts on All sports with an unfiltered read", async () => {
    answer(list({ sports: SPORTS }));
    drawAt("/catalog/sets-to-build");
    const el = await select();
    expect(Array.from(el.options).map((o) => [o.value, o.textContent])).toEqual([
      ["", "All sports"],
      ["sp-bb", "Baseball"],
      ["sp-fb", "Football"],
    ]);
    expect(el.value).toBe("");
    expect(listReads().map(([, args]) => args)).toEqual([{}]);
  });

  it("draws no select until an answer has named the sports", () => {
    mocks.call.mockReturnValue(new Promise(() => {}));
    drawAt("/catalog/sets-to-build");
    expect(screen.queryByRole("combobox")).toBeNull();
  });

  it("reads the sport from the URL, selects it, and asks for that sport only", async () => {
    answerBySport({ "sp-bb": BASEBALL }, list({ sports: SPORTS }));
    drawAt("/catalog/sets-to-build?sport=sp-bb");
    expect((await select()).value).toBe("sp-bb");
    expect(await screen.findByRole("link", { name: "Set up 2026 Topps Chrome" })).toBeTruthy();
    expect(screen.queryByText("2026 Prizm Draft Picks")).toBeNull();
    expect(listReads().map(([, args]) => args)).toEqual([{ sportId: "sp-bb" }]);
    expect(where()).toBe("/catalog/sets-to-build?sport=sp-bb");
  });

  it("carries the chosen sport into the Set up link, and only the Set up link (NEO-872)", async () => {
    answerBySport({ "sp-bb": BASEBALL }, list({ sports: SPORTS }));
    drawAt("/catalog/sets-to-build?sport=sp-bb");
    const setUp = await screen.findByRole("link", { name: "Set up 2026 Topps Chrome" });
    expect(setUp.getAttribute("href")).toBe("/catalog/set-builder/set-up?set=s1&from=sets-to-build&sport=sp-bb");
  });

  it("choosing a sport writes ?sport=, re-reads for it, and keeps the select and the previous rows meanwhile", async () => {
    let finish: (a: Answer) => void = () => {};
    mocks.call.mockImplementation((ref: string, args: { sportId?: string }) => {
      if (ref !== "setsToBuild:setsToBuild") return Promise.resolve("setUp");
      return args.sportId ? new Promise((resolve) => (finish = resolve)) : Promise.resolve(list({ sports: SPORTS }));
    });
    drawAt("/catalog/sets-to-build");
    const el = await select();
    await screen.findByText("2026 Prizm Draft Picks");
    fireEvent.change(el, { target: { value: "sp-bb" } });
    expect(where()).toBe("/catalog/sets-to-build?sport=sp-bb");
    await waitFor(() => expect(listReads()).toHaveLength(2));
    expect(listReads()[1][1]).toEqual({ sportId: "sp-bb" });
    // While the re-read is out the previous rows stay, dimmed and busy, and the select still has its options.
    expect(screen.getByText("2026 Prizm Draft Picks")).toBeTruthy();
    const busy = screen.getByRole("list");
    expect(busy.getAttribute("aria-busy")).toBe("true");
    expect(busy.className).toContain("opacity-60");
    // The region says nothing about a sport it has not read yet.
    expect(region().textContent).toBe("");
    expect((await select()).options).toHaveLength(3);
    await act(async () => finish(BASEBALL));
    expect(await screen.findByText("2026 Topps Chrome")).toBeTruthy();
    // The new answer replaces the old rows outright, under the right sport.
    expect(screen.queryByText("2026 Prizm Draft Picks")).toBeNull();
    const done = screen.getByRole("list");
    expect(done.getAttribute("aria-busy")).toBe("false");
    expect(done.className).not.toContain("opacity-60");
    expect(region().textContent).toBe("Showing 1 set in Baseball");
  });

  it("drops the kept rows when the re-read fails, never leaving the old sport's rows under the new one", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mocks.call.mockImplementation((ref: string, args: { sportId?: string }) => {
      if (ref !== "setsToBuild:setsToBuild") return Promise.resolve("setUp");
      return args.sportId === "sp-fb" ? Promise.reject(new Error("boom")) : Promise.resolve(list({ sports: SPORTS }));
    });
    drawAt("/catalog/sets-to-build");
    await screen.findByText("2026 Prizm Draft Picks");
    fireEvent.change(await select(), { target: { value: "sp-fb" } });
    expect(await screen.findByText(/Couldn.t load the list/)).toBeTruthy();
    expect(screen.queryByText("2026 Prizm Draft Picks")).toBeNull();
    expect(screen.queryByRole("list")).toBeNull();
    warn.mockRestore();
  });

  it("does not keep an empty answer's line while the next read is out", async () => {
    let finish: (a: Answer) => void = () => {};
    mocks.call.mockImplementation((ref: string, args: { sportId?: string }) => {
      if (ref !== "setsToBuild:setsToBuild") return Promise.resolve("setUp");
      return args.sportId ? new Promise((resolve) => (finish = resolve)) : Promise.resolve(list({ sets: [], total: 0, sports: SPORTS }));
    });
    drawAt("/catalog/sets-to-build");
    await screen.findByText("Nothing to build. Totally caught up.");
    fireEvent.change(await select(), { target: { value: "sp-bb" } });
    await waitFor(() => expect(listReads()).toHaveLength(2));
    expect(region().textContent).toBe("");
    await act(async () => finish(BASEBALL));
    await waitFor(() => expect(region().textContent).toBe("Showing 1 set in Baseball"));
  });

  it("choosing All sports drops the param and reads unfiltered again", async () => {
    answerBySport({ "sp-bb": BASEBALL }, list({ sports: SPORTS }));
    drawAt("/catalog/sets-to-build?sport=sp-bb");
    fireEvent.change(await select(), { target: { value: "" } });
    expect(where()).toBe("/catalog/sets-to-build");
    expect(await screen.findByText("2026 Prizm Draft Picks")).toBeTruthy();
  });

  it("changing the sport replaces the history entry: Back leaves the page instead of stepping through choices", async () => {
    answer(list({ sports: SPORTS }));
    function Back() {
      const navigate = useNavigate();
      return <button onClick={() => navigate(-1)}>back</button>;
    }
    render(
      <MemoryRouter initialEntries={["/admin/somewhere", "/catalog/sets-to-build"]} initialIndex={1}>
        <SetsToBuild />
        <Where />
        <Back />
      </MemoryRouter>,
    );
    fireEvent.change(await select(), { target: { value: "sp-fb" } });
    fireEvent.change(await select(), { target: { value: "sp-bb" } });
    expect(where()).toBe("/catalog/sets-to-build?sport=sp-bb");
    fireEvent.click(screen.getByRole("button", { name: "back" }));
    expect(where()).toBe("/admin/somewhere");
  });

  it("keeps other query params when it writes and drops the sport", async () => {
    answer(list({ sports: SPORTS }));
    drawAt("/catalog/sets-to-build?foo=1");
    fireEvent.change(await select(), { target: { value: "sp-bb" } });
    expect(where()).toBe("/catalog/sets-to-build?foo=1&sport=sp-bb");
    fireEvent.change(await select(), { target: { value: "" } });
    expect(where()).toBe("/catalog/sets-to-build?foo=1");
  });

  it("strips an id the sports list does not carry, once the list is known, and reads unfiltered", async () => {
    mocks.call.mockImplementation((ref: string, args: { sportId?: string }) =>
      ref === "setsToBuild:setsToBuild"
        ? Promise.resolve(args.sportId ? list({ sets: [], total: 0, sports: SPORTS }) : list({ sports: SPORTS }))
        : Promise.resolve("setUp"),
    );
    drawAt("/catalog/sets-to-build?sport=gone");
    await waitFor(() => expect(where()).toBe("/catalog/sets-to-build"));
    expect((await select()).value).toBe("");
    expect(await screen.findByText("2026 Prizm Draft Picks")).toBeTruthy();
    expect(screen.queryByText(/Nothing to build in/)).toBeNull();
  });

  it("names the sport in the empty line when a sport has nothing to build, and plainly for All sports", async () => {
    answerBySport({ "sp-fb": list({ sets: [], total: 0, sports: SPORTS }) }, list({ sets: [], total: 0, sports: SPORTS }));
    drawAt("/catalog/sets-to-build?sport=sp-fb");
    expect((await screen.findByText("Nothing to build in Football. Totally caught up.")).getAttribute("role")).toBe("status");
    fireEvent.change(await select(), { target: { value: "" } });
    expect(await screen.findByText("Nothing to build. Totally caught up.")).toBeTruthy();
  });

  it("a failed filtered read says so, and picking another sport reads again", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mocks.call.mockImplementation((ref: string, args: { sportId?: string }) => {
      if (ref !== "setsToBuild:setsToBuild") return Promise.resolve("setUp");
      if (args.sportId === "sp-fb") return Promise.reject(new Error("boom"));
      return Promise.resolve(list({ sports: SPORTS }));
    });
    drawAt("/catalog/sets-to-build");
    const el = await select();
    fireEvent.change(el, { target: { value: "sp-fb" } });
    expect(await screen.findByText(/Couldn.t load the list/)).toBeTruthy();
    fireEvent.change(await select(), { target: { value: "" } });
    await screen.findByText("2026 Prizm Draft Picks");
    expect(screen.queryByText(/Couldn.t load the list/)).toBeNull();
    warn.mockRestore();
  });

  it("reads nothing, and draws no select, for a non-admin with a sport in the URL", () => {
    mocks.admin = false;
    drawAt("/catalog/sets-to-build?sport=sp-bb");
    expect(mocks.call).not.toHaveBeenCalled();
    expect(screen.queryByRole("combobox")).toBeNull();
  });
});

// NEO-1159 — the "Oldest year" select: saved on change, then the list is read again.
describe("the Oldest year select (NEO-1159)", () => {
  const years = (oldest: number) => ({ oldest, newest: 2027, options: [2027, 2026, 2025] });
  const ONE = { setId: "s1", label: "2027 Topps Chrome", sportLabel: "Baseball" };
  const TWO = { setId: "s2", label: "2026 Prizm Draft Picks", sportLabel: "Football" };
  const THIS_YEAR_ONLY = list({ sets: [ONE], total: 1, sports: [], years: years(2027) });
  const FROM_2026 = list({ sets: [ONE, TWO], total: 2, sports: [], years: years(2026) });

  /** The list answers `answers` in order, one per read; the last one repeats. */
  function reads(...answers: Array<Answer | Promise<Answer>>) {
    let n = 0;
    mocks.call.mockImplementation((ref: string) =>
      ref === "setsToBuild:setsToBuild"
        ? Promise.resolve(answers[Math.min(n++, answers.length - 1)])
        : Promise.resolve("setUp"),
    );
  }
  const listReads = () => mocks.call.mock.calls.filter(([ref]) => ref === "setsToBuild:setsToBuild");
  const select = async () => (await screen.findByRole("combobox", { name: "Oldest year" })) as HTMLSelectElement;
  const region = () => screen.getAllByRole("status").find((el) => el.textContent?.startsWith("Showing") || el.textContent === "")!;

  it("offers the years the server names, newest first, with the one in effect picked", async () => {
    reads(FROM_2026);
    draw();
    const el = await select();
    expect(Array.from(el.options).map((o) => [o.value, o.textContent])).toEqual([
      ["2027", "2027"],
      ["2026", "2026"],
      ["2025", "2025"],
    ]);
    expect(el.value).toBe("2026");
    expect(el.getAttribute("aria-disabled")).toBeNull();
    expect(screen.getByRole("combobox", { name: "Sport" })).toBeTruthy();
    expect(mocks.mutate).not.toHaveBeenCalled();
  });

  it("saves on change, holds the picked year busy over dimmed rows, then re-reads and announces", async () => {
    let saved: (v: null) => void = () => {};
    let finish: (a: Answer) => void = () => {};
    mocks.mutate.mockReturnValue(new Promise((resolve) => (saved = resolve)));
    reads(THIS_YEAR_ONLY, new Promise<Answer>((resolve) => (finish = resolve)));
    draw();
    const el = await select();
    await screen.findByText("2027 Topps Chrome");
    const line = region();
    expect(line.textContent).toBe("Showing 1 set");
    el.focus();

    fireEvent.change(el, { target: { value: "2026" } });
    expect(mocks.mutate).toHaveBeenCalledWith({ year: 2026 });
    expect(el.value).toBe("2026");
    expect(el.getAttribute("aria-disabled")).toBe("true");
    expect(el.getAttribute("aria-busy")).toBe("true");
    // Not natively disabled, so keyboard focus stays on it.
    expect(el.disabled).toBe(false);
    expect(document.activeElement).toBe(el);
    const rows = screen.getByRole("list");
    expect(rows.getAttribute("aria-busy")).toBe("true");
    expect(rows.className).toContain("opacity-60");

    // A second change while the save is out is ignored.
    fireEvent.change(el, { target: { value: "2025" } });
    expect(mocks.mutate).toHaveBeenCalledTimes(1);
    expect(el.value).toBe("2026");
    expect(listReads()).toHaveLength(1);

    await act(async () => saved(null));
    await waitFor(() => expect(listReads()).toHaveLength(2));
    // Still busy until the new list answers, the old rows dimmed and the line blank.
    expect(el.value).toBe("2026");
    expect(el.getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByText("2027 Topps Chrome")).toBeTruthy();
    expect(screen.getByRole("list").getAttribute("aria-busy")).toBe("true");
    expect(line.textContent).toBe("");

    await act(async () => finish(FROM_2026));
    await waitFor(() => expect(line.textContent).toBe("Showing 2 sets"));
    expect(el.value).toBe("2026");
    expect(el.getAttribute("aria-disabled")).toBeNull();
    expect(screen.getByRole("list").getAttribute("aria-busy")).toBe("false");
    expect(await select()).toBe(el);
  });

  it("goes back to the saved year and says so when the save is refused", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mocks.mutate.mockRejectedValueOnce(new Error("boom")).mockReturnValue(new Promise(() => {}));
    reads(THIS_YEAR_ONLY);
    draw();
    const el = await select();
    await screen.findByText("2027 Topps Chrome");
    fireEvent.change(el, { target: { value: "2025" } });
    const failure = await screen.findByText("Couldn\u2019t save the oldest year. Try again.");
    expect(failure.getAttribute("role")).toBe("status");
    expect(el.value).toBe("2027");
    expect(el.getAttribute("aria-disabled")).toBeNull();
    expect(screen.getByRole("list").getAttribute("aria-busy")).toBe("false");
    expect(listReads()).toHaveLength(1);
    expect(warn).toHaveBeenCalled();
    // The next try takes the line away.
    fireEvent.change(el, { target: { value: "2026" } });
    expect(screen.queryByText(/Couldn.t save the oldest year/)).toBeNull();
    warn.mockRestore();
  });

  it("keeps the saved year shown, and usable, when the re-read after it fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mocks.mutate.mockResolvedValue(null);
    let n = 0;
    mocks.call.mockImplementation((ref: string) => {
      if (ref !== "setsToBuild:setsToBuild") return Promise.resolve("setUp");
      return n++ === 0 ? Promise.resolve(THIS_YEAR_ONLY) : Promise.reject(new Error("boom"));
    });
    draw();
    const el = await select();
    fireEvent.change(el, { target: { value: "2026" } });
    expect(await screen.findByText(/Couldn.t load the list/)).toBeTruthy();
    expect(el.value).toBe("2026");
    expect(el.getAttribute("aria-disabled")).toBeNull();
    warn.mockRestore();
  });
});
