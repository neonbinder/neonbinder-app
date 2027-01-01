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

// The page always holds two status lines: the save failure's (first) and the result's (last).
const statusLines = () => screen.getAllByRole("status").filter((el) => el.tagName === "P");
const saveLine = () => statusLines()[0];
const resultLine = () => statusLines()[statusLines().length - 1];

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
    expect(resultLine().textContent).toBe("Showing 1 set");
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
    expect(resultLine().textContent).toBe("");
    expect(screen.queryByRole("list")).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("announces the result in one always-mounted polite region, screen-reader only while sets are listed", async () => {
    answer(list());
    draw();
    const region = resultLine();
    expect(region.textContent).toBe("");
    await waitFor(() => expect(region.textContent).toBe("Showing 2 sets"));
    // The same element the whole time, hidden from sight while rows are drawn.
    expect(resultLine()).toBe(region);
    expect(region.className).toContain("sr-only");
  });

  it("turns the same region into the visible empty line when nothing is left to build", async () => {
    mocks.call.mockImplementation((ref: string) =>
      Promise.resolve(ref === "setsToBuild:setsToBuild" ? list({ sets: [], total: 0 }) : "sync"),
    );
    draw();
    const region = resultLine();
    await waitFor(() => expect(region.textContent).toBe("Nothing to build. Totally caught up."));
    expect(screen.getAllByRole("status")).toHaveLength(2);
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
    expect(statusLines().map((el) => el.textContent)).toEqual(["", ""]);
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
    expect(resultLine().textContent).toBe("");
    expect((await select()).options).toHaveLength(3);
    await act(async () => finish(BASEBALL));
    expect(await screen.findByText("2026 Topps Chrome")).toBeTruthy();
    // The new answer replaces the old rows outright, under the right sport.
    expect(screen.queryByText("2026 Prizm Draft Picks")).toBeNull();
    const done = screen.getByRole("list");
    expect(done.getAttribute("aria-busy")).toBe("false");
    expect(done.className).not.toContain("opacity-60");
    expect(resultLine().textContent).toBe("Showing 1 set in Baseball");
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
    expect(resultLine().textContent).toBe("");
    await act(async () => finish(BASEBALL));
    await waitFor(() => expect(resultLine().textContent).toBe("Showing 1 set in Baseball"));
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

// NEO-1159 — the "Oldest year" select: saved on change (latest pick wins), then the list is read again.
describe("the Oldest year select (NEO-1159)", () => {
  const FAILED = "Couldn\u2019t save the oldest year. Try again.";
  const years = (oldest: number) => ({ oldest, newest: 2027, options: [2027, 2026, 2025, 2024] });
  const ONE = { setId: "s1", label: "2027 Topps Chrome", sportLabel: "Baseball" };
  const TWO = { setId: "s2", label: "2026 Prizm Draft Picks", sportLabel: "Football" };
  const THREE = { setId: "s3", label: "2025 Bowman", sportLabel: "Baseball" };
  const THIS_YEAR_ONLY = list({ sets: [ONE], total: 1, sports: [], years: years(2027) });
  const FROM_2026 = list({ sets: [ONE, TWO], total: 2, sports: [], years: years(2026) });
  const FROM_2025 = list({ sets: [ONE, TWO, THREE], total: 3, sports: [], years: years(2025) });

  /** The list answers `answers` in order, one per read; the last one repeats. */
  function reads(...answers: Array<Answer | Promise<Answer>>) {
    let n = 0;
    mocks.call.mockImplementation((ref: string) =>
      ref === "setsToBuild:setsToBuild"
        ? Promise.resolve(answers[Math.min(n++, answers.length - 1)])
        : Promise.resolve("setUp"),
    );
  }
  /** Each save stays out until the test accepts or refuses it. */
  function saves() {
    const out: Array<{ ok: () => Promise<void>; refuse: () => Promise<void> }> = [];
    mocks.mutate.mockImplementation(
      () =>
        new Promise((resolve, reject) =>
          out.push({
            ok: () => act(async () => resolve(null)),
            refuse: () => act(async () => reject(new Error("boom"))),
          }),
        ),
    );
    return out;
  }
  const sent = () => mocks.mutate.mock.calls.map(([args]) => (args as { year: number }).year);
  const listReads = () => mocks.call.mock.calls.filter(([ref]) => ref === "setsToBuild:setsToBuild");
  const select = async () => (await screen.findByRole("combobox", { name: "Oldest year" })) as HTMLSelectElement;
  const pick = (el: HTMLSelectElement, year: number) => fireEvent.change(el, { target: { value: String(year) } });
  /** The page drawn from `THIS_YEAR_ONLY` (or the first of `answers`), with the select focused. */
  async function ready(...answers: Array<Answer | Promise<Answer>>) {
    reads(...(answers.length ? answers : [THIS_YEAR_ONLY]));
    draw();
    const el = await select();
    await screen.findByText("2027 Topps Chrome");
    el.focus();
    return el;
  }
  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => warn.mockRestore());

  it("offers the years the server names, newest first, with the one in effect picked", async () => {
    reads(FROM_2026);
    draw();
    const el = await select();
    expect(Array.from(el.options).map((o) => [o.value, o.textContent])).toEqual([
      ["2027", "2027"],
      ["2026", "2026"],
      ["2025", "2025"],
      ["2024", "2024"],
    ]);
    expect(el.value).toBe("2026");
    expect(el.getAttribute("aria-busy")).toBeNull();
    expect(screen.getByRole("combobox", { name: "Sport" })).toBeTruthy();
    expect(saveLine().textContent).toBe("");
    expect(saveLine().className).toBe("sr-only");
    expect(mocks.mutate).not.toHaveBeenCalled();
  });

  it("saves on change, holds the picked year busy over dimmed rows, then re-reads and announces", async () => {
    const out = saves();
    let finish: (a: Answer) => void = () => {};
    const el = await ready(THIS_YEAR_ONLY, new Promise<Answer>((resolve) => (finish = resolve)));
    const line = resultLine();
    expect(line.textContent).toBe("Showing 1 set");

    pick(el, 2026);
    expect(sent()).toEqual([2026]);
    expect(el.value).toBe("2026");
    expect(el.getAttribute("aria-busy")).toBe("true");
    expect(el.getAttribute("aria-disabled")).toBeNull();
    expect(el.disabled).toBe(false);
    expect(document.activeElement).toBe(el);
    const rows = screen.getByRole("list");
    expect(rows.getAttribute("aria-busy")).toBe("true");
    expect(rows.className).toContain("opacity-60");
    expect(listReads()).toHaveLength(1);

    await out[0].ok();
    await waitFor(() => expect(listReads()).toHaveLength(2));
    // Still busy until the new list answers, the old rows dimmed and the line blank.
    expect(el.value).toBe("2026");
    expect(el.getAttribute("aria-busy")).toBe("true");
    expect(screen.getByText("2027 Topps Chrome")).toBeTruthy();
    expect(screen.getByRole("list").getAttribute("aria-busy")).toBe("true");
    expect(line.textContent).toBe("");

    await act(async () => finish(FROM_2026));
    await waitFor(() => expect(line.textContent).toBe("Showing 2 sets"));
    expect(el.value).toBe("2026");
    expect(el.getAttribute("aria-busy")).toBeNull();
    expect(screen.getByRole("list").getAttribute("aria-busy")).toBe("false");
    expect(await select()).toBe(el);
    expect(document.activeElement).toBe(el);
  });

  it("takes every pick, sends one save at a time and only the newest waiting one, then reads once", async () => {
    const out = saves();
    let finish: (a: Answer) => void = () => {};
    const el = await ready(THIS_YEAR_ONLY, new Promise<Answer>((resolve) => (finish = resolve)));
    const busyNotDisabled = () => {
      expect(el.getAttribute("aria-busy")).toBe("true");
      expect(el.getAttribute("aria-disabled")).toBeNull();
      expect(el.disabled).toBe(false);
      expect(document.activeElement).toBe(el);
    };

    for (const year of [2026, 2025, 2024]) {
      pick(el, year);
      expect(el.value).toBe(String(year));
      busyNotDisabled();
    }
    expect(sent()).toEqual([2026]);

    await out[0].ok();
    expect(sent()).toEqual([2026, 2024]);
    expect(el.value).toBe("2024");
    busyNotDisabled();
    // No read between the two saves, and no count for a year already replaced.
    expect(listReads()).toHaveLength(1);
    expect(resultLine().textContent).toBe("");

    await out[1].ok();
    await waitFor(() => expect(listReads()).toHaveLength(2));
    busyNotDisabled();
    await act(async () => finish(list({ sets: [ONE, TWO, THREE], total: 3, sports: [], years: years(2024) })));
    await waitFor(() => expect(resultLine().textContent).toBe("Showing 3 sets"));
    expect(el.value).toBe("2024");
    expect(el.getAttribute("aria-busy")).toBeNull();
    expect(sent()).toEqual([2026, 2024]);
    expect(listReads()).toHaveLength(2);
    expect(saveLine().textContent).toBe("");
  });

  it("saves the newer pick when the save before it is refused, with no failure line", async () => {
    const out = saves();
    const el = await ready(THIS_YEAR_ONLY, FROM_2025);
    pick(el, 2026);
    pick(el, 2025);
    await out[0].refuse();
    expect(sent()).toEqual([2026, 2025]);
    expect(saveLine().textContent).toBe("");
    expect(el.value).toBe("2025");
    await out[1].ok();
    await waitFor(() => expect(resultLine().textContent).toBe("Showing 3 sets"));
    expect(el.value).toBe("2025");
    expect(saveLine().textContent).toBe("");
  });

  it("counts the same year picked again as newer than the save that was refused", async () => {
    const out = saves();
    const el = await ready();
    pick(el, 2026);
    pick(el, 2025);
    pick(el, 2026);
    await out[0].refuse();
    expect(sent()).toEqual([2026, 2026]);
  });

  it("goes back to the saved year, fills the mounted line, and says it again on a second failure", async () => {
    const out = saves();
    const el = await ready();
    const line = saveLine();
    expect(line.textContent).toBe("");

    pick(el, 2025);
    await out[0].refuse();
    expect(saveLine()).toBe(line);
    expect(line.textContent).toBe(FAILED);
    expect(line.className).not.toContain("sr-only");
    expect(el.value).toBe("2027");
    expect(el.getAttribute("aria-busy")).toBeNull();
    expect(screen.getByRole("list").getAttribute("aria-busy")).toBe("false");
    expect(resultLine().textContent).toBe("Showing 1 set");
    expect(listReads()).toHaveLength(1);
    expect(document.activeElement).toBe(el);
    expect(warn).toHaveBeenCalled();

    // The next try empties the line, so the same words arrive again.
    pick(el, 2026);
    expect(line.textContent).toBe("");
    await out[1].refuse();
    expect(saveLine()).toBe(line);
    expect(line.textContent).toBe(FAILED);
    expect(el.value).toBe("2027");
  });

  it("after a final refusal shows the year an earlier save stored, and reads its list", async () => {
    const out = saves();
    let finish: (a: Answer) => void = () => {};
    const el = await ready(THIS_YEAR_ONLY, new Promise<Answer>((resolve) => (finish = resolve)));
    pick(el, 2026);
    pick(el, 2025);
    await out[0].ok();
    await out[1].refuse();
    expect(el.value).toBe("2026");
    expect(saveLine().textContent).toBe(FAILED);
    expect(el.getAttribute("aria-busy")).toBe("true");
    await waitFor(() => expect(listReads()).toHaveLength(2));
    await act(async () => finish(FROM_2026));
    await waitFor(() => expect(resultLine().textContent).toBe("Showing 2 sets"));
    expect(el.value).toBe("2026");
    expect(el.getAttribute("aria-busy")).toBeNull();
  });

  it("keeps the newer pick on screen when the re-read before it answers late", async () => {
    const out = saves();
    let first: (a: Answer) => void = () => {};
    let second: (a: Answer) => void = () => {};
    const el = await ready(
      THIS_YEAR_ONLY,
      new Promise<Answer>((resolve) => (first = resolve)),
      new Promise<Answer>((resolve) => (second = resolve)),
    );
    pick(el, 2026);
    await out[0].ok();
    await waitFor(() => expect(listReads()).toHaveLength(2));
    pick(el, 2025);
    await act(async () => first(FROM_2026));
    expect(el.value).toBe("2025");
    expect(el.getAttribute("aria-busy")).toBe("true");
    expect(screen.getByRole("list").getAttribute("aria-busy")).toBe("true");
    expect(resultLine().textContent).toBe("");
    await out[1].ok();
    await waitFor(() => expect(listReads()).toHaveLength(3));
    expect(el.value).toBe("2025");
    expect(el.getAttribute("aria-busy")).toBe("true");
    await act(async () => second(FROM_2025));
    await waitFor(() => expect(resultLine().textContent).toBe("Showing 3 sets"));
    expect(el.value).toBe("2025");
    expect(el.getAttribute("aria-busy")).toBeNull();
  });

  it("shows the stored year when a pick is refused while the read for it is still out", async () => {
    const out = saves();
    let finish: (a: Answer) => void = () => {};
    const el = await ready(THIS_YEAR_ONLY, new Promise<Answer>((resolve) => (finish = resolve)));
    pick(el, 2026);
    await out[0].ok();
    await waitFor(() => expect(listReads()).toHaveLength(2));
    pick(el, 2025);
    await out[1].refuse();
    expect(el.value).toBe("2026");
    expect(el.getAttribute("aria-busy")).toBe("true");
    expect(saveLine().textContent).toBe(FAILED);
    await act(async () => finish(FROM_2026));
    await waitFor(() => expect(el.getAttribute("aria-busy")).toBeNull());
    expect(el.value).toBe("2026");
    expect(listReads()).toHaveLength(2);
  });

  it("keeps the saved year shown, and usable, when the re-read after it fails", async () => {
    mocks.mutate.mockResolvedValue(null);
    let n = 0;
    mocks.call.mockImplementation((ref: string) => {
      if (ref !== "setsToBuild:setsToBuild") return Promise.resolve("setUp");
      return n++ === 0 ? Promise.resolve(THIS_YEAR_ONLY) : Promise.reject(new Error("boom"));
    });
    draw();
    const el = await select();
    pick(el, 2026);
    expect(await screen.findByText(/Couldn.t load the list/)).toBeTruthy();
    expect(el.value).toBe("2026");
    expect(el.getAttribute("aria-busy")).toBeNull();
    expect(el.getAttribute("aria-disabled")).toBeNull();
  });
});
