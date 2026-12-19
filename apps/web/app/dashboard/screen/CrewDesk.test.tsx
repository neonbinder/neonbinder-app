/**
 * NEO-536 — the crew on the dashboard: "Report to our crew" on a Sync status
 * set that holds back cards only the crew can fix, and the crew section under
 * Sync status (the collector's open asks; an admin's from every collector).
 * Only the signed-in page has a crew; the demo (no provider) draws neither.
 */

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState, type ReactNode } from "react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SYNC_REPORT_GROUP_COUNT_CAP } from "@/lib/collection/sync-report";
import { getDashboard, type DashboardData, type SyncProblemSet } from "../fake-data";
import DashboardScreen from "./DashboardScreen";
import { alsoReportedLine } from "@/app/admin/card-requests/syncReportCopy";
import { WITHDREW_SHOWN_MS } from "./CrewDesk";
import { CREW_DESK_WAITING } from "@/convex/crewDesk";
import { askShow, askThreadHref, CrewProvider, MY_REQUESTS_HREF, WAITING_SHOWN, type Crew, type CrewAsk, type CrewDeskData } from "./crew";
import { heldLead, heldOrder, HELD_PREVIEW } from "./SyncStatus";

afterEach(cleanup);

const EMPTY_DESK: CrewDeskData = { mine: [], mineOpen: 0, mineMore: 0, waiting: null, waitingMore: false };

function crewOf(over: Partial<Crew> = {}): Crew {
  return {
    desk: EMPTY_DESK,
    openReportOf: () => null,
    awaitingOf: () => null,
    report: vi.fn(async () => ({ requestId: "req-1", noteAdded: true })),
    withdraw: vi.fn(async () => null),
    ...over,
  };
}

/** The demo's collector, its first held-back set made one only the crew can fix. */
function crewSet(over: Partial<SyncProblemSet> = {}): { data: DashboardData; set: SyncProblemSet } {
  const data = getDashboard();
  const status = data.syncStatus!;
  const set: SyncProblemSet = { ...status.problems[0], variantId: "variant-1", crewFix: "all", ...over };
  return { data: { ...data, syncStatus: { ...status, problems: [set, ...status.problems.slice(1)] } }, set };
}

function draw(data: DashboardData, crew: Crew | null) {
  const screenEl = <DashboardScreen data={data} />;
  return render(
    <MemoryRouter initialEntries={["/dashboard"]}>
      {crew ? <CrewProvider value={crew}>{screenEl}</CrewProvider> : screenEl}
    </MemoryRouter>,
  );
}

const reportButton = (set: SyncProblemSet) =>
  screen.queryByRole("button", { name: `Report to our crew about ${set.setLabel} on eBay` });

const ask = (over: Partial<CrewAsk> & Pick<CrewAsk, "id" | "kind">): CrewAsk => ({ label: `Ask ${over.id}`, at: 1, ...over });

describe("the lead over a set's held-back cards says who fixes them", () => {
  const base = { marketplace: "ebay" as const };
  it("the collector: fix what each card says, wherever the fix is (NEO-762)", () => {
    expect(heldLead({ ...base, heldBack: 1 })).toBe("1 card held back from eBay. Fix what it says and it goes up next sync:");
    expect(heldLead({ ...base, heldBack: 3 })).toBe(
      "3 cards held back from eBay. Fix what each one says and it goes up next sync:",
    );
  });

  it("the crew, every card: short, and no colon (the action is the Report button); this one, or these", () => {
    expect(heldLead({ ...base, heldBack: 1, crewFix: "all" })).toBe(
      "1 card held back from eBay. Our crew has to fix this one, so give us a shout.",
    );
    expect(heldLead({ ...base, heldBack: 4, crewFix: "all" })).toBe(
      "4 cards held back from eBay. Our crew has to fix these, so give us a shout.",
    );
  });

  it("a set holding only refused cards has no crew lead (NEO-762: they are reportable, not the crew's to fix)", () => {
    expect(heldLead({ ...base, heldBack: 2 })).not.toMatch(/crew/i);
  });

  it("a report the crew marked fixed drops the shout: the line under the tiles says where it stands", () => {
    expect(heldLead({ ...base, heldBack: 4, crewFix: "all" }, true)).toBe("4 cards held back from eBay.");
    expect(heldLead({ ...base, heldBack: 4, crewFix: "some" }, true)).toBe(
      "4 cards held back from eBay. Fix yours on the card. The rest are on us.",
    );
  });

  it("both: fix yours, the rest are on us", () => {
    expect(heldLead({ ...base, heldBack: 4, crewFix: "some" })).toBe(
      "4 cards held back from eBay. Fix yours on the card. The rest are on us.",
    );
  });

  it("the screen draws the crew's lead on the set", () => {
    const { data, set } = crewSet();
    draw(data, crewOf());
    const sync = screen.getByRole("region", { name: "Sync status" });
    expect(within(sync).getByText(heldLead(set))).toBeTruthy();
  });
});

describe("a row opens the chip that holds its thread, and says how it stands (NEO-720)", () => {
  const section = () => screen.getByRole("region", { name: "With our crew" });
  const REPORT = { id: "r1", kind: "report" as const, label: "2024 Topps Chrome Base", platform: "ebay" as const };

  it("closed lands on Closed, unread on New reply, anything else on Open", () => {
    expect(askShow({ closed: true })).toBe("closed");
    expect(askShow({ closed: true, unread: true })).toBe("newReply");
    expect(askShow({ unread: true })).toBe("newReply");
    expect(askShow({})).toBe("open");
    expect(askThreadHref("x")).toBe("/requests?request=x");
    expect(askThreadHref("x", "closed")).toBe("/requests?request=x&show=closed");
  });

  it("a closed row links to Closed, says closed to a screen reader, and wears the list's pill", () => {
    const desk: CrewDeskData = {
      ...EMPTY_DESK,
      mineOpen: 1,
      mine: [
        ask({ ...REPORT, closed: true, resolution: "fixed", awaiting: "syncToSee", crewReplied: true }),
        ask({ id: "c2", kind: "card", label: "Open card", lastFrom: "collector" }),
      ],
    };
    draw(getDashboard(), crewOf({ desk }));
    const [closed, open] = within(section()).getAllByRole("listitem");
    const link = within(closed).getByRole("link", { name: /^2024 Topps Chrome Base/ });
    expect(link.getAttribute("href")).toBe("/requests?request=r1&show=closed");
    expect(link.textContent).toMatch(/, closed request, asked \S/);
    expect(link.textContent).not.toMatch(/open request/);
    expect(within(closed).getByText("Fixed")).toBeTruthy();
    expect(within(open).getByRole("link", { name: /^Open card/ }).textContent).toMatch(/, open request, asked \S/);
  });

  it("\"Sync to see it land.\" is inside the row's link to the thread", () => {
    const desk: CrewDeskData = {
      ...EMPTY_DESK,
      mine: [ask({ ...REPORT, closed: true, awaiting: "syncToSee", crewText: "League's set.", crewReplied: true })],
    };
    draw(getDashboard(), crewOf({ desk }));
    const link = within(section()).getByRole("link", { name: /^2024 Topps Chrome Base/ });
    expect(within(link).getByText("Sync to see it land.")).toBeTruthy();
  });

  it("an open row with no message under it says \"Waiting on our crew\", as the list does", () => {
    const desk: CrewDeskData = {
      ...EMPTY_DESK,
      mineOpen: 2,
      mine: [
        ask({ ...REPORT, crewReplied: false }),
        ask({ id: "c2", kind: "card", label: "Crew wrote last", lastFrom: "crew", crewReplied: true }),
      ],
    };
    draw(getDashboard(), crewOf({ desk }));
    const [waiting, theirMove] = within(section()).getAllByRole("listitem");
    expect(within(waiting).getByText("Waiting on our crew")).toBeTruthy();
    expect(within(theirMove).queryByText("Waiting on our crew")).toBeNull();
  });
});

describe("Sync status for a report the crew marked fixed (NEO-720)", () => {
  it("waiting on a sync: the fix line and the set's Sync, never Report to our crew again", async () => {
    const { data, set } = crewSet();
    const crew = crewOf({ awaitingOf: () => ({ requestId: "req-5", awaiting: "syncToSee" }) });
    draw(data, crew);
    const article = screen.getByRole("article", { name: `${set.setLabel} on eBay` });
    expect(within(article).getByText(/^Our crew fixed it\. Sync to see it land\./)).toBeTruthy();
    expect(reportButton(set)).toBeNull();
    // "Our crew has to fix this one / these..." is the lead for a set nobody has fixed yet.
    expect(within(article).queryByText(/Our crew has to fix/)).toBeNull();
    expect(within(article).getByText(heldLead(set, true))).toBeTruthy();
  });

  it("still held after a clean sync: the desk's own line, with the way to reply", () => {
    const { data, set } = crewSet();
    draw(data, crewOf({ awaitingOf: () => ({ requestId: "req-5", awaiting: "stillHeld" }) }));
    const article = screen.getByRole("article", { name: `${set.setLabel} on eBay` });
    expect(within(article).getByText(/^Still held back after your sync\./)).toBeTruthy();
    const reply = within(article).getByRole("link", { name: /^Reply to tell the crew\./ });
    expect(reply.getAttribute("href")).toBe("/requests?request=req-5&show=closed");
    expect(reportButton(set)).toBeNull();
  });

  it("a new open report on the set reads Reported again, not the fix line", () => {
    const { data, set } = crewSet();
    draw(
      data,
      crewOf({
        openReportOf: () => "req-6",
        awaitingOf: () => ({ requestId: "req-5", awaiting: "syncToSee" }),
      }),
    );
    const article = screen.getByRole("article", { name: `${set.setLabel} on eBay` });
    expect(within(article).queryByText(/Our crew fixed it/)).toBeNull();
    expect(within(article).getByRole("link", { name: /^Reported, see thread/ })).toBeTruthy();
  });
});

describe("a mixed set's tiles say which cards are the crew's", () => {
  /** The demo's Finest set, its first `crew` cards made ones only the crew can fix, `size` cards in all. */
  function mixedSet(size: number, crew: number): { data: DashboardData; set: SyncProblemSet } {
    const data = getDashboard();
    const status = data.syncStatus!;
    const finest = status.problems[1];
    const cards = finest.cards.slice(0, size).map((c, i) => (i < crew ? { ...c, code: i % 2 ? ("notOnSheet" as const) : ("noLink" as const) } : c));
    const set: SyncProblemSet = { ...finest, cards, heldBack: size, variantId: "variant-2", crewFix: crew === size ? "all" : "some" };
    return { data: { ...data, syncStatus: { ...status, problems: [status.problems[0], set] } }, set };
  }

  const tiles = (set: SyncProblemSet) =>
    within(screen.getByRole("article", { name: `${set.setLabel} on eBay` })).getAllByRole("listitem");

  it("tags each crew tile \"On our crew\" in words, and sorts them before the collector's own", () => {
    const { data, set } = mixedSet(3, 1);
    draw(data, crewOf());
    const items = tiles(set);
    expect(items).toHaveLength(3);
    // The crew's card is an error: it shows first, in pink, and the collector's own follow in yellow.
    const hrefOf = (li: HTMLElement) => decodeURIComponent(within(li).getByRole("link").getAttribute("href") ?? "");
    expect(hrefOf(items[0])).toContain(String(set.cards[0].card.id));
    expect(hrefOf(items[2])).toContain(String(set.cards[2].card.id));
    expect(within(items[0]).getByRole("link").className).toContain("border-notice-danger-rule");
    expect(within(items[1]).getByRole("link").className).toContain("border-notice-warn-rule");
    expect(within(items[0]).getByText("On our crew")).toBeTruthy();
    expect(within(items[1]).queryByText("On our crew")).toBeNull();
    expect(within(items[2]).queryByText("On our crew")).toBeNull();
    // The tag is part of the tile's link, so a reader hears it too.
    expect(within(items[0]).getByRole("link").textContent).toContain("On our crew");
  });

  it("a title-too-long held card is a crew card: tagged \"On our crew\" and sorted before the collector's own", () => {
    const { data, set } = mixedSet(3, 0);
    const cards = set.cards.map((c, i) => (i === 0 ? { ...c, code: "titleTooLong" as const } : c));
    const withTitle = { ...set, cards, crewFix: "some" as const };
    draw({ ...data, syncStatus: { ...data.syncStatus!, problems: [data.syncStatus!.problems[0], withTitle] } }, crewOf());
    const items = tiles(withTitle);
    expect(items).toHaveLength(3);
    expect(within(items[0]).getByText("On our crew")).toBeTruthy();
    expect(within(items[1]).queryByText("On our crew")).toBeNull();
    expect(within(items[2]).queryByText("On our crew")).toBeNull();
  });

  it("the crew's tiles lead the preview, the collector's own fold behind them, and Show all brings them", () => {
    const { data, set } = mixedSet(8, 2);
    draw(data, crewOf());
    expect(tiles(set)).toHaveLength(HELD_PREVIEW);
    expect(screen.queryAllByText("On our crew")).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: new RegExp(`^Show all 8 held back in ${set.setLabel}`) }));
    const items = tiles(set);
    expect(items).toHaveLength(8);
    expect(within(items[0]).getByText("On our crew")).toBeTruthy();
    expect(within(items[1]).getByText("On our crew")).toBeTruthy();
    expect(screen.queryAllByText("On our crew")).toHaveLength(2);
  });

  it("a set whose every card is the crew's still marks each pink tile in words: a pink tile is never colour alone", () => {
    const { data, set } = mixedSet(3, 3);
    draw(data, crewOf());
    expect(set.crewFix).toBe("all");
    expect(screen.queryAllByText("On our crew")).toHaveLength(3);
  });

  it("a refused card is pink and sorts first but has no \"On our crew\" pill, and its set keeps the Report (NEO-762)", () => {
    const { data, set } = mixedSet(3, 0);
    const cards = set.cards.map((c, i) => (i === 0 ? { ...c, code: "rejected" as const, reason: "eBay turned this one down. Reason: It didn't go live." } : c));
    const refused: SyncProblemSet = { ...set, cards, crewFix: undefined, reportable: true };
    draw({ ...data, syncStatus: { ...data.syncStatus!, problems: [data.syncStatus!.problems[0], refused] } }, crewOf());
    const items = tiles(refused);
    expect(items).toHaveLength(3);
    expect(within(items[0]).getByText("eBay turned this one down. Reason: It didn't go live.")).toBeTruthy();
    expect(within(items[0]).getByRole("link").className).toContain("border-notice-danger-rule");
    expect(within(items[1]).getByRole("link").className).toContain("border-notice-warn-rule");
    expect(within(items[0]).queryByText("On our crew")).toBeNull();
    expect(screen.queryAllByText("On our crew")).toHaveLength(0);
    expect(screen.queryByText(/Our crew has to fix/)).toBeNull();
    // The Report stays, so they can still ask the crew.
    expect(reportButton(refused)).not.toBeNull();
  });

  it("a set with a card that needs eBay's settings links there once, beside the Report, outside every tile (NEO-762)", () => {
    const { data, set } = mixedSet(3, 0);
    const cards = set.cards.map((c, i) =>
      i < 2 ? { ...c, code: "rejected" as const, reason: "eBay turned this one down.", inEbaySettings: true as const } : c,
    );
    const refused: SyncProblemSet = { ...set, cards, crewFix: undefined, reportable: true };
    draw({ ...data, syncStatus: { ...data.syncStatus!, problems: [data.syncStatus!.problems[0], refused] } }, crewOf());
    const links = screen.getAllByRole("link", { name: `Open eBay settings for ${refused.setLabel}` });
    expect(links).toHaveLength(1);
    expect(links[0].getAttribute("href")).toBe("/profile/credentials?platform=ebay");
    // Never nested in a tile: a tile is already a link.
    expect(links[0].parentElement?.closest("a")).toBeNull();
    expect(links[0].parentElement?.tagName).toBe("P");
    expect(reportButton(refused)).not.toBeNull();
  });

  it("no link when no card in the set needs eBay's settings (the card fixes it)", () => {
    const { data } = mixedSet(3, 0);
    draw(data, crewOf());
    expect(screen.queryByRole("link", { name: /Open eBay settings/ })).toBeNull();
  });

  it("the demo's one pink tile wears the words too, and its fix tiles carry none", () => {
    draw(getDashboard(), null);
    expect(screen.queryAllByText("On our crew")).toHaveLength(1);
  });

  it("heldOrder puts the crew's errors first and keeps each kind in the read's order", () => {
    const cards = [
      { id: 1, code: "noLink" as const },
      { id: 2, code: "noPrice" as const },
      { id: 3, code: "rejected" as const },
      { id: 4 },
      { id: 5, code: "noPhoto" as const },
    ];
    expect(heldOrder(cards).map((c) => c.id)).toEqual([1, 3, 2, 4, 5]);
  });
});

describe("Report to our crew on Sync status", () => {
  it("the demo (no crew) draws a Report button that sends nothing, flips to \"Reported to our crew\" and takes focus, and no crew section", () => {
    const data = getDashboard();
    // The demo's one pink tile: a card with no BuySportsCards match, first in the list.
    const set = data.syncStatus!.problems[2];
    draw(data, null);
    const name = `Report to our crew about ${set.setLabel} on BuySportsCards`;
    const button = screen.getByRole("button", { name });
    // Directly under the pink tiles.
    expect(button.closest("div")?.previousElementSibling?.tagName).toBe("UL");
    expect(button.closest("div")?.previousElementSibling?.textContent).toContain("On our crew");
    // The other sets hold back only what the collector fixes: no Report there.
    expect(screen.getAllByRole("button", { name: /^Report to our crew/ })).toHaveLength(1);
    fireEvent.click(button);
    expect(screen.queryByRole("button", { name })).toBeNull();
    const reported = screen.getByText(/^Reported to our crew/).closest("p")!;
    expect(reported.textContent).toBe(`Reported to our crew about ${set.setLabel} on BuySportsCards`);
    expect(document.activeElement).toBe(reported);
    expect(screen.queryByRole("region", { name: "With our crew" })).toBeNull();
    expect(screen.queryByRole("region", { name: "From collectors" })).toBeNull();
  });

  it("shows only on a set holding back a card only the crew can fix", () => {
    const { data, set } = crewSet();
    draw(data, crewOf());
    expect(reportButton(set)).not.toBeNull();
    // The demo's other set holds back only cards the collector fixes.
    expect(screen.getAllByRole("button", { name: /^Report to our crew/ })).toHaveLength(1);
  });

  it("also on a set whose last sync failed, with or without a crew card (NEO-720), but not one with no id to report by", () => {
    const failed = crewSet({ failure: "The marketplace didn't answer." });
    draw(failed.data, crewOf());
    expect(reportButton(failed.set)).not.toBeNull();
    cleanup();
    const failedNoCrewCard = crewSet({ failure: "The marketplace didn't answer.", crewFix: undefined });
    draw(failedNoCrewCard.data, crewOf());
    expect(reportButton(failedNoCrewCard.set)).not.toBeNull();
    cleanup();
    const noId = crewSet({ variantId: undefined });
    draw(noId.data, crewOf());
    expect(reportButton(noId.set)).toBeNull();
  });

  it("opens a note, Enter sends it, and the set reads Reported from the open reports", async () => {
    const { data, set } = crewSet();
    const report = vi.fn(async (_input: Parameters<Crew["report"]>[0]) => ({ requestId: "req-9", noteAdded: true }));
    function Harness({ children }: { children: ReactNode }) {
      const [reported, setReported] = useState(false);
      const crew = crewOf({
        openReportOf: (variantId, platform) => (reported && variantId === "variant-1" && platform === "ebay" ? "req-9" : null),
        report: async (input) => {
          const out = await report(input);
          setReported(true);
          return out;
        },
      });
      return <CrewProvider value={crew}>{children}</CrewProvider>;
    }
    render(
      <MemoryRouter initialEntries={["/dashboard"]}>
        <Harness>
          <DashboardScreen data={data} />
        </Harness>
      </MemoryRouter>,
    );
    fireEvent.click(reportButton(set)!);
    const note = screen.getByRole("textbox", { name: `Note for our crew (optional) about ${set.setLabel} on eBay` });
    expect(document.activeElement).toBe(note);
    expect(note.getAttribute("maxlength")).toBe("500");
    fireEvent.change(note, { target: { value: "Card 12 is linked to the wrong player" } });
    await act(async () => {
      fireEvent.submit(note.closest("form")!);
    });
    expect(report).toHaveBeenCalledWith({
      variantId: "variant-1",
      platform: "ebay",
      note: "Card 12 is linked to the wrong player",
    });
    const sync = screen.getByRole("region", { name: "Sync status" });
    const status = await within(sync).findByText(/^Reported\. Our crew's on it\./);
    await waitFor(() => expect(document.activeElement).toBe(status.closest("p")));
    expect(reportButton(set)).toBeNull();
    // The line carries the way to the thread, and nothing about a note that went in.
    const open = within(sync).getByRole("link", { name: /^Open request/ });
    expect(open.getAttribute("href")).toBe(askThreadHref("req-9", "open"));
    expect(within(sync).queryByText(/thread is full/)).toBeNull();
  });

  it("a note the thread was too full to take is said, with the report still sent", async () => {
    const { data, set } = crewSet();
    function Harness({ children }: { children: ReactNode }) {
      const [reported, setReported] = useState(false);
      const crew = crewOf({
        openReportOf: () => (reported ? "req-9" : null),
        report: async () => {
          setReported(true);
          return { requestId: "req-9", noteAdded: false };
        },
      });
      return <CrewProvider value={crew}>{children}</CrewProvider>;
    }
    render(
      <MemoryRouter initialEntries={["/dashboard"]}>
        <Harness>
          <DashboardScreen data={data} />
        </Harness>
      </MemoryRouter>,
    );
    fireEvent.click(reportButton(set)!);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: `Send report on ${set.setLabel} on eBay` }));
    });
    const sync = screen.getByRole("region", { name: "Sync status" });
    expect(await within(sync).findByText("Your note wasn't added because the thread is full.")).toBeTruthy();
    expect(within(sync).getByRole("link", { name: /^Open request/ })).toBeTruthy();
  });

  it("a set with an open request reads \"Reported, see thread\" on load, linking to it, with no button", () => {
    const { data, set } = crewSet();
    draw(data, crewOf({ openReportOf: (v, p) => (v === "variant-1" && p === "ebay" ? "req-7" : null) }));
    expect(reportButton(set)).toBeNull();
    const link = screen.getByRole("link", { name: /^Reported, see thread/ });
    expect(link.getAttribute("href")).toBe(askThreadHref("req-7", "open"));
  });

  it("Escape backs out without sending, and focus goes back to the button", () => {
    const { data, set } = crewSet();
    const crew = crewOf();
    draw(data, crew);
    fireEvent.click(reportButton(set)!);
    const note = screen.getByRole("textbox", { name: /^Note for our crew/ });
    fireEvent.keyDown(note, { key: "Escape" });
    expect(screen.queryByRole("textbox", { name: /^Note for our crew/ })).toBeNull();
    expect(crew.report).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(reportButton(set));
  });

  it("Cancel backs out too", () => {
    const { data, set } = crewSet();
    draw(data, crewOf());
    fireEvent.click(reportButton(set)!);
    fireEvent.click(screen.getByRole("button", { name: `Cancel report on ${set.setLabel} on eBay` }));
    expect(screen.queryByRole("textbox", { name: /^Note for our crew/ })).toBeNull();
  });

  it("a refused report shows the backend's sentence and keeps the note open", async () => {
    const { data, set } = crewSet();
    const why = "You have 50 reports open. Withdraw one, or wait for the crew to close some.";
    draw(data, crewOf({ report: vi.fn(async () => ({ error: why })) }));
    fireEvent.click(reportButton(set)!);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: `Send report on ${set.setLabel} on eBay` }));
    });
    expect(screen.getByRole("alert").textContent).toBe(why);
    const note = screen.getByRole("textbox", { name: /^Note for our crew/ });
    expect(note.getAttribute("aria-invalid")).toBe("true");
  });

  it("the form's alert is there, empty, before anything goes wrong, so a refusal is announced", () => {
    const { data, set } = crewSet();
    draw(data, crewOf());
    fireEvent.click(reportButton(set)!);
    const form = screen.getByRole("textbox", { name: /^Note for our crew/ }).closest("form")!;
    expect(within(form).getByRole("alert").textContent).toBe("");
  });

  it("sent, but the read never says Reported: the keyboard goes back to the button, and nothing moves it later", async () => {
    const { data, set } = crewSet();
    const { rerender } = draw(data, crewOf());
    fireEvent.click(reportButton(set)!);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: `Send report on ${set.setLabel} on eBay` }));
    });
    expect(document.activeElement).toBe(reportButton(set));
    // Focus moves on; a later render must not pull it back.
    const other = screen.getByRole("heading", { level: 1 });
    other.tabIndex = -1;
    other.focus();
    rerender(
      <MemoryRouter initialEntries={["/dashboard"]}>
        <CrewProvider value={crewOf()}>
          <DashboardScreen data={data} />
        </CrewProvider>
      </MemoryRouter>,
    );
    expect(document.activeElement).toBe(other);
  });
});

describe("the crew section under Sync status", () => {
  it("draws nothing with nothing open, or while it loads", () => {
    draw(getDashboard(), crewOf());
    expect(screen.queryByRole("region", { name: "With our crew" })).toBeNull();
    cleanup();
    draw(getDashboard(), crewOf({ desk: undefined }));
    expect(screen.queryByRole("region", { name: "With our crew" })).toBeNull();
    cleanup();
    draw(getDashboard(), crewOf({ desk: { ...EMPTY_DESK, waiting: [] } }));
    expect(screen.queryByRole("region", { name: "From collectors" })).toBeNull();
  });

  it("a collector sees their open asks, one line each, right under Sync status, and More opens My requests", () => {
    const desk: CrewDeskData = {
      ...EMPTY_DESK,
      mine: [
        ask({ id: "r1", kind: "report", label: "2024 Topps Chrome Base", platform: "ebay" }),
        ask({ id: "c1", kind: "card", label: "2024 Topps Chrome #12 Ohtani" }),
        ask({ id: "s1", kind: "set", label: "1991 Upper Deck Final Edition" }),
      ],
      mineOpen: 7,
      mineMore: 4,
    };
    draw(getDashboard(), crewOf({ desk }));
    const mine = screen.getByRole("region", { name: "With our crew" });
    const sync = screen.getByRole("region", { name: "Sync status" });
    expect(sync.compareDocumentPosition(mine) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(mine).getAllByRole("listitem")).toHaveLength(3);
    expect(within(mine).getByText("Sync report")).toBeTruthy();
    expect(within(mine).getByText("Card request")).toBeTruthy();
    expect(within(mine).getByText("Set request")).toBeTruthy();
    expect(within(mine).getByText("7 open")).toBeTruthy();
    // Only a report is withdrawn here; every row opens its own thread, its name telling it apart.
    expect(within(mine).getAllByRole("button", { name: /^Withdraw/ })).toHaveLength(1);
    const card = within(mine).getByRole("link", { name: /^2024 Topps Chrome #12 Ohtani/ });
    expect(card.getAttribute("href")).toBe(askThreadHref("c1", "open"));
    expect(card.textContent).toMatch(/Card request.*, open request, asked \S/);
    const set = within(mine).getByRole("link", { name: /^1991 Upper Deck Final Edition/ });
    expect(set.getAttribute("href")).toBe(askThreadHref("s1", "open"));
    expect(set.textContent).toMatch(/Set request.*, open request/);
    const report = within(mine).getByRole("link", { name: /^2024 Topps Chrome Base/ });
    expect(report.getAttribute("href")).toBe("/requests?request=r1&show=open");
    expect(within(mine).getByRole("link", { name: "4 more in My requests" }).getAttribute("href")).toBe(MY_REQUESTS_HREF);
    expect(screen.queryByRole("region", { name: "From collectors" })).toBeNull();
  });

  /** A crew whose withdraw drops the row from the desk, as the real read does, when `drop` is pressed (or at once). */
  function WithdrawHarness({
    asks,
    data,
    dropAtOnce = true,
  }: {
    asks: CrewAsk[];
    data: DashboardData;
    dropAtOnce?: boolean;
  }) {
    const [mine, setMine] = useState(asks);
    const [gone, setGone] = useState<string | null>(null);
    const crew = crewOf({
      desk: { ...EMPTY_DESK, mine },
      withdraw: async (id) => {
        if (dropAtOnce) setMine((m) => m.filter((a) => a.id !== id));
        else setGone(id);
        return null;
      },
    });
    return (
      <MemoryRouter initialEntries={["/dashboard"]}>
        <CrewProvider value={crew}>
          <DashboardScreen data={data} />
        </CrewProvider>
        <button type="button" onClick={() => setMine((m) => m.filter((a) => a.id !== gone))}>
          Read catches up
        </button>
      </MemoryRouter>
    );
  }

  const REPORT_ASK = ask({ id: "r1", kind: "report", label: "2024 Topps Chrome Base", platform: "ebay" });

  it("the withdraw line is there, empty, before any withdraw, so it is announced", () => {
    draw(getDashboard(), crewOf({ desk: { ...EMPTY_DESK, mine: [REPORT_ASK] } }));
    expect(screen.getAllByRole("status").some((el) => el.textContent === "")).toBe(true);
    // And each report's row has its alert ready too.
    const mine = screen.getByRole("region", { name: "With our crew" });
    expect(within(mine).getByRole("alert").textContent).toBe("");
  });

  it("withdrawing the last ask says so, and the keyboard lands on Sync status's heading", async () => {
    render(<WithdrawHarness asks={[REPORT_ASK]} data={getDashboard()} />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Withdraw report for 2024 Topps Chrome Base on eBay" }));
    });
    expect(screen.queryByRole("region", { name: "With our crew" })).toBeNull();
    expect(screen.getByText("Withdrew the report on 2024 Topps Chrome Base (eBay).").getAttribute("role")).toBe("status");
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { level: 2, name: "Sync status" })));
  });

  it("with another ask left, the keyboard lands on With our crew's heading", async () => {
    render(<WithdrawHarness asks={[REPORT_ASK, ask({ id: "c1", kind: "card", label: "A card" })]} data={getDashboard()} />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Withdraw report for 2024 Topps Chrome Base on eBay" }));
    });
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { level: 2, name: "With our crew" })));
  });

  it("with no Sync status either, the keyboard lands on the page's h1, never the page", async () => {
    const data: DashboardData = { ...getDashboard(), syncStatus: null };
    render(<WithdrawHarness asks={[REPORT_ASK]} data={data} />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Withdraw report for 2024 Topps Chrome Base on eBay" }));
    });
    const h1 = screen.getByRole("heading", { level: 1 });
    await waitFor(() => expect(document.activeElement).toBe(h1));
    expect(h1.getAttribute("tabindex")).toBe("-1");
  });

  it("the keyboard waits for the read to drop the row before it moves", async () => {
    render(<WithdrawHarness asks={[REPORT_ASK]} data={getDashboard()} dropAtOnce={false} />);
    const withdraw = screen.getByRole("button", { name: "Withdraw report for 2024 Topps Chrome Base on eBay" });
    withdraw.focus();
    await act(async () => {
      fireEvent.click(withdraw);
    });
    // Said at once; the row is still drawn, so nothing moves yet.
    expect(screen.getByText("Withdrew the report on 2024 Topps Chrome Base (eBay).")).toBeTruthy();
    expect(document.activeElement).toBe(withdraw);
    fireEvent.click(screen.getByRole("button", { name: "Read catches up" }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { level: 2, name: "Sync status" })));
  });

  it("two requests of one name read apart by when each was asked", () => {
    const desk: CrewDeskData = {
      ...EMPTY_DESK,
      mine: [
        ask({ id: "a", kind: "card", label: "1991 Donruss #1 Ripken", at: Date.UTC(2026, 10, 1, 15) }),
        ask({ id: "b", kind: "card", label: "1991 Donruss #1 Ripken", at: Date.UTC(2026, 10, 9, 15) }),
      ],
    };
    draw(getDashboard(), crewOf({ desk }));
    const [one, two] = within(screen.getByRole("region", { name: "With our crew" })).getAllByRole("link", { name: /^1991 Donruss/ });
    expect(one.textContent).not.toBe(two.textContent);
  });

  it("while it withdraws, the button says so and its name still starts with Withdraw", async () => {
    const desk: CrewDeskData = { ...EMPTY_DESK, mine: [REPORT_ASK] };
    draw(getDashboard(), crewOf({ desk, withdraw: vi.fn(() => new Promise<string | null>(() => {})) }));
    fireEvent.click(screen.getByRole("button", { name: "Withdraw report for 2024 Topps Chrome Base on eBay" }));
    const busy = await screen.findByRole("button", { name: "Withdrawing… report for 2024 Topps Chrome Base on eBay" });
    expect(busy.getAttribute("aria-disabled")).toBe("true");
    expect(busy.hasAttribute("aria-label")).toBe(false);
  });

  it("an older withdraw's timer never clears a newer withdraw's line", async () => {
    vi.useFakeTimers();
    const spy = vi.spyOn(globalThis, "setTimeout");
    try {
      const other = ask({ id: "r2", kind: "report", label: "2023 Bowman Draft Base", platform: "ebay" });
      render(<WithdrawHarness asks={[REPORT_ASK, other]} data={getDashboard()} />);
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Withdraw report for 2024 Topps Chrome Base on eBay" }));
      });
      const firstTimer = spy.mock.calls.filter(([, ms]) => ms === WITHDREW_SHOWN_MS).at(-1)![0] as () => void;
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Withdraw report for 2023 Bowman Draft Base on eBay" }));
      });
      // The first line's timer fires in the gap before React cleaned it up.
      act(() => firstTimer());
      const line = screen.getByText("Withdrew the report on 2023 Bowman Draft Base (eBay).");
      expect(line.textContent).not.toBe("");
      act(() => {
        vi.advanceTimersByTime(WITHDREW_SHOWN_MS);
      });
      expect(line.textContent).toBe("");
    } finally {
      spy.mockRestore();
      vi.useRealTimers();
    }
  });

  it("two withdraws that say the same words: the older one's timer still never clears the newer line", async () => {
    vi.useFakeTimers();
    const spy = vi.spyOn(globalThis, "setTimeout");
    try {
      // The same report asked for twice (same words on both lines), told apart by id.
      const twin = ask({ id: "r2", kind: "report", label: "2024 Topps Chrome Base", platform: "ebay" });
      render(<WithdrawHarness asks={[REPORT_ASK, twin]} data={getDashboard()} />);
      const withdrawName = /^Withdraw report for 2024 Topps Chrome Base on eBay/;
      await act(async () => {
        fireEvent.click(screen.getAllByRole("button", { name: withdrawName })[0]);
      });
      const firstTimer = spy.mock.calls.filter(([, ms]) => ms === WITHDREW_SHOWN_MS).at(-1)![0] as () => void;
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: withdrawName }));
      });
      // The first line's timer fires in the gap before React cleaned it up.
      act(() => firstTimer());
      const line = screen.getByText("Withdrew the report on 2024 Topps Chrome Base (eBay).");
      expect(line.textContent).not.toBe("");
      act(() => {
        vi.advanceTimersByTime(WITHDREW_SHOWN_MS);
      });
      expect(line.textContent).toBe("");
    } finally {
      spy.mockRestore();
      vi.useRealTimers();
    }
  });

  it(`the withdraw line clears itself after ${WITHDREW_SHOWN_MS} ms, and the line stays mounted`, async () => {
    vi.useFakeTimers();
    try {
      render(<WithdrawHarness asks={[REPORT_ASK, ask({ id: "c1", kind: "card", label: "A card" })]} data={getDashboard()} />);
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Withdraw report for 2024 Topps Chrome Base on eBay" }));
      });
      const line = screen.getByText("Withdrew the report on 2024 Topps Chrome Base (eBay).");
      act(() => {
        vi.advanceTimersByTime(WITHDREW_SHOWN_MS - 1);
      });
      expect(line.textContent).not.toBe("");
      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(line.textContent).toBe("");
      expect(line.getAttribute("role")).toBe("status");
      expect(line.isConnected).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("the next withdraw clears the last one's line as it starts", async () => {
    const second = ask({ id: "r2", kind: "report", label: "1993 Finest Base", platform: "bsc" });
    let release: (v: string | null) => void = () => {};
    let calls = 0;
    function Harness() {
      const [mine, setMine] = useState([REPORT_ASK, second]);
      const crew = crewOf({
        desk: { ...EMPTY_DESK, mine },
        withdraw: (id) => {
          calls += 1;
          if (calls === 1) {
            setMine((m) => m.filter((a) => a.id !== id));
            return Promise.resolve(null);
          }
          return new Promise<string | null>((resolve) => {
            release = resolve;
          });
        },
      });
      return (
        <MemoryRouter initialEntries={["/dashboard"]}>
          <CrewProvider value={crew}>
            <DashboardScreen data={getDashboard()} />
          </CrewProvider>
        </MemoryRouter>
      );
    }
    render(<Harness />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Withdraw report for 2024 Topps Chrome Base on eBay" }));
    });
    const line = screen.getByText("Withdrew the report on 2024 Topps Chrome Base (eBay).");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Withdraw report for 1993 Finest Base on BuySportsCards" }));
    });
    expect(line.textContent).toBe("");
    await act(async () => {
      release(null);
    });
    expect(line.textContent).toBe("Withdrew the report on 1993 Finest Base (BuySportsCards).");
  });

  it("Withdraw calls the withdraw with the report's id", async () => {
    const desk: CrewDeskData = {
      ...EMPTY_DESK,
      mine: [ask({ id: "r1", kind: "report", label: "2024 Topps Chrome Base", platform: "ebay" })],
    };
    const crew = crewOf({ desk });
    draw(getDashboard(), crew);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Withdraw report for 2024 Topps Chrome Base on eBay" }));
    });
    expect(crew.withdraw).toHaveBeenCalledWith("r1");
  });

  it("a refused withdraw says why on its row", async () => {
    const desk: CrewDeskData = {
      ...EMPTY_DESK,
      mine: [ask({ id: "r1", kind: "report", label: "2024 Topps Chrome Base", platform: "bsc" })],
    };
    draw(getDashboard(), crewOf({ desk, withdraw: vi.fn(async () => "The crew closed that report already.") }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Withdraw report for 2024 Topps Chrome Base on BuySportsCards" }));
    });
    expect(within(screen.getByRole("region", { name: "With our crew" })).getByRole("alert").textContent).toBe(
      "The crew closed that report already.",
    );
  });

  it("an admin sees every collector's asks, each opening its review", () => {
    const desk: CrewDeskData = {
      ...EMPTY_DESK,
      waiting: [
        ask({ id: "card-1", kind: "card", label: "Card one" }),
        ask({ id: "set-1", kind: "set", label: "Set one" }),
        ask({ id: "rep-1", kind: "report", label: "Report one", platform: "ebay", alsoReportedBy: 3 }),
        ask({ id: "rep-2", kind: "report", label: "Report two", platform: "bsc", alsoReportedBy: 0 }),
      ],
    };
    draw(getDashboard(), crewOf({ desk }));
    const waiting = screen.getByRole("region", { name: "From collectors" });
    expect(within(waiting).getByRole("link", { name: /^Card one/ }).getAttribute("href")).toBe("/admin/card-requests?open=card-1");
    expect(within(waiting).getByRole("link", { name: /^Set one/ }).getAttribute("href")).toBe("/admin/card-requests?open=set-1");
    expect(within(waiting).getByRole("link", { name: /^Report one/ }).getAttribute("href")).toBe(
      "/admin/card-requests?kind=sync&open=rep-1",
    );
    expect(within(waiting).getByText("+3 reported")).toBeTruthy();
    expect(within(waiting).queryAllByText(/reported$/)).toHaveLength(1);
    expect(within(waiting).getByText("4 waiting")).toBeTruthy();
    // The tag is seen; a reader hears who else reported it, and when each was asked.
    expect(within(waiting).getByText("+3 reported").getAttribute("aria-hidden")).toBe("true");
    // One look with Collector Requests: the crew's blue pill, never the warning amber.
    expect(within(waiting).getByText("+3 reported").className).toContain("text-neon-blue-text");
    expect(within(waiting).getByText("+3 reported").className).not.toContain("notice-warn");
    const reportOne = within(waiting).getByRole("link", { name: /^Report one/ });
    expect(reportOne.textContent).toContain("also reported by 3 other collectors");
    expect(reportOne.textContent).toMatch(/asked \S/);
    expect(screen.queryByRole("region", { name: "With our crew" })).toBeNull();
  });

  it("an admin's photo suggestion reads \"Photo suggestion\" and opens its review on Collector Requests (NEO-381)", () => {
    const desk: CrewDeskData = {
      ...EMPTY_DESK,
      waiting: [ask({ id: "photo-1", kind: "photo", label: "1985 Topps #1 Gooden" })],
    };
    draw(getDashboard(), crewOf({ desk }));
    const waiting = screen.getByRole("region", { name: "From collectors" });
    expect(within(waiting).getByText("Photo suggestion")).toBeTruthy();
    const link = within(waiting).getByRole("link", { name: /^1985 Topps #1 Gooden/ });
    expect(link.getAttribute("href")).toBe("/admin/card-requests?open=photo-1");
    expect(link.textContent).toContain("Photo suggestion");
  });

  it("a collector's open photo suggestion reads \"Photo suggestion\" and opens its thread, with no Withdraw here (NEO-381)", () => {
    const desk: CrewDeskData = {
      ...EMPTY_DESK,
      mine: [ask({ id: "photo-2", kind: "photo", label: "1985 Topps #1 Gooden" })],
      mineOpen: 1,
    };
    draw(getDashboard(), crewOf({ desk }));
    const mine = screen.getByRole("region", { name: "With our crew" });
    expect(within(mine).getByText("Photo suggestion")).toBeTruthy();
    const link = within(mine).getByRole("link", { name: /^1985 Topps #1 Gooden/ });
    expect(link.getAttribute("href")).toBe(askThreadHref("photo-2", "open"));
    expect(within(mine).queryAllByRole("button", { name: /^Withdraw/ })).toHaveLength(0);
  });

  it("two asks of the same name read apart by when each was asked", () => {
    const desk: CrewDeskData = {
      ...EMPTY_DESK,
      waiting: [
        ask({ id: "a", kind: "card", label: "1991 Donruss #1 Ripken", at: Date.UTC(2026, 10, 1, 15) }),
        ask({ id: "b", kind: "card", label: "1991 Donruss #1 Ripken", at: Date.UTC(2026, 10, 9, 15) }),
      ],
    };
    draw(getDashboard(), crewOf({ desk }));
    const [one, two] = within(screen.getByRole("region", { name: "From collectors" })).getAllByRole("link", { name: /^1991 Donruss/ });
    expect(one.textContent).not.toBe(two.textContent);
  });

  it(`"+N reported" reads "${SYNC_REPORT_GROUP_COUNT_CAP}+ reported" at the cap, and a reader hears "${SYNC_REPORT_GROUP_COUNT_CAP} or more"`, () => {
    const desk: CrewDeskData = {
      ...EMPTY_DESK,
      waiting: [ask({ id: "r", kind: "report", label: "Busy set", platform: "bsc", alsoReportedBy: SYNC_REPORT_GROUP_COUNT_CAP })],
    };
    draw(getDashboard(), crewOf({ desk }));
    const link = within(screen.getByRole("region", { name: "From collectors" })).getByRole("link", { name: /^Busy set/ });
    expect(within(link).getByText(`${SYNC_REPORT_GROUP_COUNT_CAP}+ reported`)).toBeTruthy();
    expect(link.textContent).toContain(`also reported by ${SYNC_REPORT_GROUP_COUNT_CAP} or more other collectors`);
  });

  it("more waiting than the read names, but none past what is shown: the link still says there are more", () => {
    const waiting = Array.from({ length: WAITING_SHOWN }, (_, i) => ask({ id: `c${i}`, kind: "card", at: i }));
    draw(getDashboard(), crewOf({ desk: { ...EMPTY_DESK, waiting, waitingMore: true } }));
    const region = screen.getByRole("region", { name: "From collectors" });
    expect(within(region).getByRole("link", { name: "More on Collector Requests" }).getAttribute("href")).toBe("/admin/card-requests");
  });

  it("the server reads exactly as many of each kind as the dashboard draws", () => {
    expect(CREW_DESK_WAITING).toBe(WAITING_SHOWN);
  });

  it(`an admin's list names the oldest ${WAITING_SHOWN}; the rest open Collector Requests`, () => {
    const waiting = Array.from({ length: WAITING_SHOWN + 3 }, (_, i) => ask({ id: `c${i}`, kind: "card", at: i }));
    draw(getDashboard(), crewOf({ desk: { ...EMPTY_DESK, waiting, waitingMore: true } }));
    const region = screen.getByRole("region", { name: "From collectors" });
    expect(within(region).getAllByRole("listitem")).toHaveLength(WAITING_SHOWN);
    expect(within(region).getByRole("link", { name: "3+ more on Collector Requests" }).getAttribute("href")).toBe("/admin/card-requests");
    expect(within(region).getByText(`${WAITING_SHOWN + 3}+ waiting`)).toBeTruthy();
  });

  it("an admin with asks of their own sees both lists", () => {
    const desk: CrewDeskData = {
      mine: [ask({ id: "mine-1", kind: "set", label: "Mine" })],
      mineOpen: 1,
      mineMore: 0,
      waiting: [ask({ id: "theirs-1", kind: "card", label: "Theirs" })],
      waitingMore: false,
    };
    draw(getDashboard(), crewOf({ desk }));
    expect(screen.getByRole("region", { name: "With our crew" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "From collectors" })).toBeTruthy();
  });

  it("the crew section never makes New on NeonBinder lead", () => {
    const data: DashboardData = {
      ...getDashboard(),
      sales: null,
      building: [],
      syncStatus: null,
      intake: { total: 0, waiting: 0, needsYou: 0, uploads: [], preview: [] },
      unlistedBoxes: [],
    };
    const desk: CrewDeskData = { ...EMPTY_DESK, mine: [ask({ id: "s1", kind: "set", label: "Mine" })] };
    const without = draw(data, crewOf());
    const ledWithout = without.container.innerHTML.indexOf("New on NeonBinder") < without.container.innerHTML.indexOf("Your binders");
    cleanup();
    const withDesk = draw(data, crewOf({ desk }));
    const ledWith = withDesk.container.innerHTML.indexOf("New on NeonBinder") < withDesk.container.innerHTML.indexOf("Your binders");
    expect(ledWith).toBe(ledWithout);
  });

  it(`"+N reported" is one wording on the dashboard and Collector Requests: "${SYNC_REPORT_GROUP_COUNT_CAP}+" at the count's cap`, () => {
    expect(alsoReportedLine(0)).toBeNull();
    expect(alsoReportedLine(1)).toBe("+1 reported");
    expect(alsoReportedLine(SYNC_REPORT_GROUP_COUNT_CAP)).toBe(`${SYNC_REPORT_GROUP_COUNT_CAP}+ reported`);
  });
});

describe("what is new on a collector's asks (NEO-720)", () => {
  const section = () => screen.getByRole("region", { name: "With our crew" });
  const REPORT = { id: "r1", kind: "report" as const, label: "2024 Topps Chrome Base", platform: "ebay" as const };

  it("an unopened crew reply tags the row \"New reply\" and says what the crew wrote", () => {
    const desk: CrewDeskData = {
      ...EMPTY_DESK,
      mineOpen: 1,
      mine: [ask({ ...REPORT, unread: true, crewText: "Relinked it.", crewReplied: true })],
    };
    draw(getDashboard(), crewOf({ desk }));
    const row = within(section()).getAllByRole("listitem")[0];
    expect(within(row).getByText("New reply")).toBeTruthy();
    expect(within(row).getByText("Our crew: Relinked it.")).toBeTruthy();
    // The crew has written: no Withdraw.
    expect(within(row).queryByRole("button", { name: /^Withdraw/ })).toBeNull();
  });

  it("a request with no crew message yet keeps its Withdraw, and a plain row has no tag or words", () => {
    draw(getDashboard(), crewOf({ desk: { ...EMPTY_DESK, mineOpen: 1, mine: [ask({ ...REPORT, crewReplied: false })] } }));
    const row = within(section()).getAllByRole("listitem")[0];
    expect(within(row).getByRole("button", { name: /^Withdraw/ })).toBeTruthy();
    expect(within(row).queryByText("New reply")).toBeNull();
    expect(within(row).queryByText(/^Our crew:/)).toBeNull();
  });

  it("a closed request with a new reply still shows, with no open count", () => {
    const desk: CrewDeskData = {
      ...EMPTY_DESK,
      mine: [ask({ ...REPORT, closed: true, unread: true, crewText: "Not a bug: it's a sheet row.", crewReplied: true })],
    };
    draw(getDashboard(), crewOf({ desk }));
    expect(within(section()).getByText("New reply")).toBeTruthy();
    expect(within(section()).getByText("Our crew: Not a bug: it's a sheet row.")).toBeTruthy();
    expect(within(section()).queryByText(/ open$/)).toBeNull();
    expect(within(section()).queryByRole("button", { name: /^Withdraw/ })).toBeNull();
  });

  it("a fixed report waiting on a sync says what the crew wrote, then to sync", () => {
    const desk: CrewDeskData = {
      ...EMPTY_DESK,
      mine: [ask({ ...REPORT, closed: true, awaiting: "syncToSee", crewText: "League's set.", crewReplied: true })],
    };
    draw(getDashboard(), crewOf({ desk }));
    const paragraphs = within(section())
      .getAllByText(/^(Our crew: League's set\.|Sync to see it land\.)$/)
      .map((p) => p.textContent);
    expect(paragraphs).toEqual(["Our crew: League's set.", "Sync to see it land."]);
  });

  it("a fixed report still held back after a sync says so, and tells the collector to reply", () => {
    const desk: CrewDeskData = {
      ...EMPTY_DESK,
      mine: [ask({ ...REPORT, closed: true, awaiting: "stillHeld", crewText: "League's set.", crewReplied: true })],
    };
    draw(getDashboard(), crewOf({ desk }));
    expect(within(section()).getByText("Still held back after your sync. Reply to tell the crew.")).toBeTruthy();
    expect(within(section()).queryByText("Sync to see it land.")).toBeNull();
  });

  it("an admin's \"From collectors\" row tags a collector's unopened message \"New message\"", () => {
    const waiting = [ask({ id: "w1", kind: "report", label: "Their set", platform: "ebay", unread: true }), ask({ id: "w2", kind: "card", label: "Their card" })];
    draw(getDashboard(), crewOf({ desk: { ...EMPTY_DESK, waiting } }));
    const rows = within(screen.getByRole("region", { name: "From collectors" })).getAllByRole("listitem");
    expect(within(rows[0]).getByText("New message")).toBeTruthy();
    expect(within(rows[1]).queryByText("New message")).toBeNull();
  });
});
