/**
 * NEO-645 — where the Tidy Up walk is lives in the URL.
 *
 * Driven under a real MemoryRouter, so push vs replace and Back are the
 * router's own. Two tests drive a long walk against a history that keeps only
 * 50 entries, as Chromium does.
 */
import { act, render } from "@testing-library/react";
import {
  MemoryRouter,
  UNSAFE_createMemoryHistory as createMemoryHistory,
  unstable_HistoryRouter as HistoryRouter,
  useLocation,
  useNavigate,
  useNavigationType,
} from "react-router";
import { describe, expect, it } from "vitest";
import {
  TIDY_MAX_DEPTH,
  TIDY_PARAM,
  parseTidyParam,
  useTidyWalkUrl,
  withTidyParam,
  type TidyWalkUrl,
} from "./useTidyWalkUrl";

describe("parseTidyParam", () => {
  it("is closed with no value, an empty one, or an over-long one", () => {
    expect(parseTidyParam(null)).toEqual({ kind: "closed" });
    expect(parseTidyParam("  ")).toEqual({ kind: "closed" });
    expect(parseTidyParam("x".repeat(200))).toEqual({ kind: "closed" });
  });

  it("reads the two reserved values and otherwise a card id", () => {
    expect(parseTidyParam("first")).toEqual({ kind: "first" });
    expect(parseTidyParam("done")).toEqual({ kind: "done" });
    expect(parseTidyParam(" abc123 ")).toEqual({ kind: "card", cardId: "abc123" });
  });
});

describe("withTidyParam", () => {
  it("sets and removes the key and leaves the drill's params alone", () => {
    const base = new URLSearchParams("sport=s&set=t");
    expect(withTidyParam(base, "first").toString()).toBe("sport=s&set=t&tidy=first");
    expect(withTidyParam(new URLSearchParams("sport=s&tidy=x"), null).toString()).toBe("sport=s");
  });
});

type Probe = { url: TidyWalkUrl | null; search: string; type: string; nav: ReturnType<typeof useNavigate> | null };

/**
 * A memory history that behaves like Chromium's session history: it keeps at
 * most `cap` entries (the oldest fall off), and `go(n)` past what is left does
 * nothing at all.
 */
function cappedHistory(initial: string, cap = 50) {
  const base = createMemoryHistory({ initialEntries: [initial], v5Compat: true });
  let index = 0; // absolute position since the history began
  let length = 1; // absolute count of entries since the history began
  let evicted = 0; // entries that fell off the front
  const counts = { pushes: 0, replaces: 0 };
  const history = Object.create(base, {
    push: {
      value: (...args: Parameters<typeof base.push>) => {
        counts.pushes++;
        index += 1;
        length = index + 1; // a push drops everything ahead of it
        if (length - evicted > cap) evicted += 1;
        base.push(...args);
      },
    },
    replace: {
      value: (...args: Parameters<typeof base.replace>) => {
        counts.replaces++;
        base.replace(...args);
      },
    },
    go: {
      value: (delta: number) => {
        const target = index + delta;
        if (target < evicted || target > length - 1) return;
        index = target;
        base.go(delta);
      },
    },
  }) as typeof base;
  return { history, counts };
}

function mount(initial: string, history?: ReturnType<typeof cappedHistory>["history"]) {
  const probe: Probe = { url: null, search: "", type: "", nav: null };
  function Harness() {
    probe.url = useTidyWalkUrl();
    probe.search = useLocation().search;
    probe.type = useNavigationType();
    probe.nav = useNavigate();
    return null;
  }
  render(
    history ? (
      <HistoryRouter history={history}>
        <Harness />
      </HistoryRouter>
    ) : (
      <MemoryRouter initialEntries={[initial]}>
        <Harness />
      </MemoryRouter>
    ),
  );
  return probe;
}

describe("useTidyWalkUrl", () => {
  it("reads the position from the URL", () => {
    const probe = mount("/?sport=s&tidy=card1");
    expect(probe.url!.location).toEqual({ kind: "card", cardId: "card1" });
  });

  it("opens the walk with a push, keeping the drill's params", () => {
    const probe = mount("/?sport=s");
    act(() => probe.url!.open());
    expect(probe.search).toBe(`?sport=s&${TIDY_PARAM}=first`);
    expect(probe.type).toBe("PUSH");
  });

  it("pushes a move between cards and Back steps to the card before", () => {
    const probe = mount("/?tidy=a");
    act(() => probe.url!.goToCard("b", "a"));
    expect(probe.search).toBe("?tidy=b");
    expect(probe.type).toBe("PUSH");
    expect(probe.url!.canStepBack).toBe(true);
    act(() => probe.url!.stepBack());
    expect(probe.search).toBe("?tidy=a");
    expect(probe.url!.canStepBack).toBe(false);
  });

  it("replaceCard (Delete card) swaps the entry in place and keeps the card it was reached from and its depth", () => {
    const probe = mount("/?sport=s");
    act(() => probe.url!.open());
    act(() => probe.url!.showCard("a"));
    act(() => probe.url!.goToCard("b", "a"));
    act(() => probe.url!.replaceCard("c"));
    expect(probe.search).toBe("?sport=s&tidy=c");
    expect(probe.type).toBe("REPLACE");
    // Still reached from a: footer Back and the browser's Back are both a.
    expect(probe.url!.canStepBack).toBe(true);
    act(() => probe.url!.stepBack());
    expect(probe.search).toBe("?sport=s&tidy=a");
    // The depth survived, so closing still leaves the walk entirely.
    act(() => probe.url!.close());
    expect(probe.search).toBe("?sport=s");
  });

  it("replaceCard on a card with nothing before it leaves nothing to step back to", () => {
    const probe = mount("/?tidy=a");
    act(() => probe.url!.replaceCard("b"));
    expect(probe.search).toBe("?tidy=b");
    expect(probe.url!.canStepBack).toBe(false);
  });

  it("browser Back within the first moves steps to the previous card, one at a time", () => {
    const probe = mount("/?sport=s");
    act(() => probe.url!.open());
    act(() => probe.url!.showCard("c0"));
    for (let i = 0; i < 5; i++) act(() => probe.url!.goToCard(`c${i + 1}`, `c${i}`));
    expect(probe.search).toBe("?sport=s&tidy=c5");
    for (let i = 4; i >= 0; i--) {
      act(() => probe.nav!(-1));
      expect(probe.search).toBe(`?sport=s&tidy=c${i}`);
      expect(probe.type).toBe("POP");
    }
  });

  it("replaces `first` and a bad id with a card, so Back never lands on them", () => {
    const probe = mount("/?tidy=first");
    act(() => probe.url!.showCard("a"));
    expect(probe.search).toBe("?tidy=a");
    expect(probe.type).toBe("REPLACE");
  });

  it("pushes the end screen, and replaces it when there was nothing to walk", () => {
    const probe = mount("/?tidy=a");
    act(() => probe.url!.finish("a"));
    expect(probe.search).toBe("?tidy=done");
    expect(probe.type).toBe("PUSH");
    act(() => probe.url!.showDone());
    expect(probe.type).toBe("REPLACE");
  });

  it("closes a walk that was pasted or refreshed into with a replace and drops only its own key", () => {
    const probe = mount("/?sport=s&tidy=a");
    act(() => probe.url!.close());
    expect(probe.search).toBe("?sport=s");
    expect(probe.type).toBe("REPLACE");
    expect(probe.url!.location).toEqual({ kind: "closed" });
  });

  describe("restart (NEO-681, Tidy Up All: the next row's walk)", () => {
    it("replaces the end screen's entry with the next row's `first`, keeps the depth, and Back lands on the row's last card", () => {
      const probe = mount("/?set=s&row=r1&tidyAll=1");
      act(() => probe.url!.open());
      act(() => probe.url!.showCard("a"));
      act(() => probe.url!.goToCard("b", "a"));
      act(() => probe.url!.finish("b"));
      expect(probe.search).toBe("?set=s&row=r1&tidyAll=1&tidy=done");
      act(() => probe.url!.restart((p) => p.set("row", "r2")));
      expect(probe.search).toBe("?set=s&row=r2&tidyAll=1&tidy=first");
      expect(probe.type).toBe("REPLACE");
      // The next row's first card is a correction, not a stop.
      act(() => probe.url!.showCard("x"));
      expect(probe.search).toBe("?set=s&row=r2&tidyAll=1&tidy=x");
      // Back from it is the previous row's last card.
      act(() => probe.nav!(-1));
      expect(probe.search).toBe("?set=s&row=r1&tidyAll=1&tidy=b");
    });

    it("keeps the depth, so Save for later in a later row still leaves by the same number of steps", () => {
      const probe = mount("/?set=s&row=r1&tidyAll=1");
      act(() => probe.url!.open());
      act(() => probe.url!.showCard("a"));
      act(() => probe.url!.finish("a"));
      act(() => probe.url!.restart((p) => p.set("row", "r2")));
      act(() => probe.url!.showCard("x"));
      act(() => probe.url!.goToCard("y", "x"));
      act(() => probe.url!.close());
      expect(probe.search).toBe("?set=s&row=r1&tidyAll=1");
      expect(probe.type).toBe("POP");
      expect(probe.url!.location).toEqual({ kind: "closed" });
    });

    it("a walk with no depth restarts with a replace and still has nothing of ours to go back to", () => {
      const probe = mount("/?row=r1&tidy=done");
      act(() => probe.url!.restart((p) => p.set("row", "r2")));
      expect(probe.search).toBe("?row=r2&tidy=first");
      act(() => probe.url!.close());
      expect(probe.search).toBe("?row=r2");
    });
  });

  describe("leaving takes the walk out of history (Back never reopens it)", () => {
    it("Done after a walk of several cards goes back to the entry before the walk opened", () => {
      const probe = mount("/?sport=s");
      act(() => probe.url!.open());
      act(() => probe.url!.showCard("a")); // `first` becomes the first card: a replace, depth kept
      act(() => probe.url!.goToCard("b", "a"));
      act(() => probe.url!.goToCard("c", "b"));
      act(() => probe.url!.finish("c"));
      expect(probe.search).toBe("?sport=s&tidy=done");
      act(() => probe.url!.close());
      // Back from the checklist is now what was before the walk, not "?tidy=c".
      expect(probe.search).toBe("?sport=s");
      expect(probe.type).toBe("POP");
      expect(probe.url!.location).toEqual({ kind: "closed" });
      act(() => probe.nav!(-1));
      expect(probe.search).not.toContain("tidy");
    });

    it("Save for later on the first card leaves the same way", () => {
      const probe = mount("/?sport=s");
      act(() => probe.url!.open());
      act(() => probe.url!.showCard("a"));
      act(() => probe.url!.close());
      expect(probe.search).toBe("?sport=s");
      expect(probe.type).toBe("POP");
    });

    it("counts only this sitting's entries after a step back", () => {
      const probe = mount("/?sport=s");
      act(() => probe.url!.open());
      act(() => probe.url!.showCard("a"));
      act(() => probe.url!.goToCard("b", "a"));
      act(() => probe.url!.stepBack());
      expect(probe.search).toBe("?sport=s&tidy=a");
      act(() => probe.url!.close());
      expect(probe.search).toBe("?sport=s");
    });

    it("a walk with no depth (a pasted link, a new tab) has nothing before it that is ours: it only drops the param", () => {
      const probe = mount("/?sport=s&tidy=a");
      act(() => probe.url!.goToCard("b", "a")); // no depth to carry
      act(() => probe.url!.close());
      expect(probe.search).toBe("?sport=s");
      expect(probe.type).toBe("REPLACE");
    });

    it("100 moves against a 50-entry history stop pushing at the cap and still close back to the page the walk opened from", () => {
      const { history, counts } = cappedHistory("/?sport=s");
      const probe = mount("/?sport=s", history);
      act(() => probe.url!.open());
      act(() => probe.url!.showCard("c0"));
      for (let i = 0; i < 99; i++) act(() => probe.url!.goToCard(`c${i + 1}`, `c${i}`));
      act(() => probe.url!.finish("c99"));
      expect(probe.search).toBe("?sport=s&tidy=done");
      // The open, then one push per move until the walk is TIDY_MAX_DEPTH deep.
      expect(counts.pushes).toBe(1 + TIDY_MAX_DEPTH);
      act(() => probe.url!.close());
      expect(probe.search).toBe("?sport=s");
      expect(probe.type).toBe("POP");
      expect(probe.url!.location).toEqual({ kind: "closed" });
    });

    it("the capped history fails the unbounded way: a push per move leaves go(-n) stranded", () => {
      const { history } = cappedHistory("/?sport=s");
      for (let i = 0; i < 60; i++) history.push(`/?tidy=c${i}`);
      history.go(-60);
      expect(history.location.search).toBe("?tidy=c59");
    });

    it("past the cap, footer Back returns to the card the last move left, not the entry behind", () => {
      const { history } = cappedHistory("/?sport=s");
      const probe = mount("/?sport=s", history);
      act(() => probe.url!.open());
      act(() => probe.url!.showCard("c0"));
      for (let i = 0; i < TIDY_MAX_DEPTH + 10; i++) act(() => probe.url!.goToCard(`c${i + 1}`, `c${i}`));
      const last = TIDY_MAX_DEPTH + 10;
      expect(probe.search).toBe(`?sport=s&tidy=c${last}`);
      expect(probe.url!.canStepBack).toBe(true);
      act(() => probe.url!.stepBack());
      expect(probe.search).toBe(`?sport=s&tidy=c${last - 1}`);
      expect(probe.type).toBe("REPLACE");
      act(() => probe.url!.close());
      expect(probe.search).toBe("?sport=s");
    });

    it("still reads a pasted ?tidy=<id>", () => {
      const probe = mount("/?sport=s&tidy=card9");
      expect(probe.url!.location).toEqual({ kind: "card", cardId: "card9" });
    });
  });
});
