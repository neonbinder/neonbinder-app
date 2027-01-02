/**
 * NEO-976 — `/admin/card-requests?kind=photos`, the shared photos an admin
 * approves or rejects: the view lives in the URL (Back and refresh restore
 * it), a card's front and back sit together, one photo, a selection (in calls
 * of 50) or a whole checklist can be decided, a rejection offers Undo, and the
 * keyboard goes somewhere sensible when a photo leaves the list.
 *
 * The open checklist's photos are a fake paged read that the test changes, as
 * the live query does after a mutation; the checklist list is read on demand.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useEffect, useState } from "react";
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_REVIEW_PHOTOS_PER_CALL } from "@/convex/lib/photoReview";
import { expectAccessibleInBothModes } from "@/lib/testing/axe";

const server = vi.hoisted(() => ({
  photos: [] as unknown[],
  /** Photos of other checklists, by id; any other reads `photos`. */
  others: new Map<string, unknown[]>(),
  status: "Exhausted" as string,
  /** A checklist's own read status, by id; any other reads `status`. */
  statuses: new Map<string, string>(),
  listeners: new Set<() => void>(),
  loadMore: vi.fn(),
  reads: [] as unknown[],
  read: vi.fn(),
  one: vi.fn(),
  mutations: new Map<string, ReturnType<typeof vi.fn>>(),
  queue: [] as unknown[],
}));

vi.mock("convex/react", async () => {
  const { getFunctionName } = await import("convex/server");
  const convex = {
    query: (ref: never, args: unknown) => {
      if (getFunctionName(ref) === "catalogPhotos:reviewChecklist") return server.one(args);
      server.reads.push(args);
      return server.read(args);
    },
  };
  return {
    useConvex: () => convex,
    useQuery: (ref: never, args: unknown) => {
      // The chip's photos-to-review count (NEO-976) is on every view, and no request queue.
      if (args === "skip" || getFunctionName(ref) === "catalogPhotos:reviewCount") return undefined;
      server.queue.push(getFunctionName(ref));
      return { rows: [], more: false };
    },
    useMutation: (ref: never) => server.mutations.get(getFunctionName(ref))!,
    usePaginatedQuery: (_ref: never, { checklistId }: { checklistId: string }) => {
      const [, tick] = useState(0);
      useEffect(() => {
        const listener = () => tick((n) => n + 1);
        server.listeners.add(listener);
        return () => void server.listeners.delete(listener);
      }, []);
      const results = server.others.get(checklistId) ?? server.photos;
      return { results, status: server.statuses.get(checklistId) ?? server.status, loadMore: server.loadMore };
    },
  };
});

import AdminCollectorRequestsPage from "./page";
import { PHOTO_PAGE, SETTLE_MS } from "./ScanPhotoQueue";

const set = {
  _id: "set1",
  name: "Topps Chrome",
  season: "2024",
  sport: { _id: "sp1", name: "Baseball" },
  year: null,
  manufacturer: null,
};
const variant = {
  _id: "v1",
  level: "insert",
  name: "Gold Refractor",
  kind: "parallel",
  variantType: null,
  insert: null,
  parallel: null,
  cardCount: 100,
  baseCardCount: 100,
};
const ROW = { checklistId: "v1", set, variant, liveCount: 2, waitingCount: 1, more: false };

function photo(id: string, number: number, side: "front" | "back", over: Record<string, unknown> = {}) {
  return {
    photoId: id,
    cardId: `c${number}`,
    pairKey: `c${number}:copy${number}`,
    side,
    state: "live",
    card: {
      cardNumber: String(number),
      cardName: "",
      players: [{ _id: `p${number}`, name: `Player ${number}` }],
      set,
      variant,
    },
    imageUrl: `https://photos.invalid/${id}.jpg`,
    thumbUrl: `https://photos.invalid/${id}-thumb.jpg`,
    ...over,
  };
}

const change = (photos: unknown[], status = "Exhausted") =>
  act(async () => {
    server.photos = photos;
    server.status = status;
    server.listeners.forEach((l) => l());
  });

/** A mutation that takes the photos it was given out of the list, as the live read would. */
const takes = <T,>(answer: (ids: string[]) => T) =>
  vi.fn(async ({ photoIds }: { photoIds: string[] }) => {
    server.photos = (server.photos as { photoId: string }[]).filter((p) => !photoIds.includes(p.photoId));
    server.listeners.forEach((l) => l());
    return answer(photoIds);
  });

const mutation = (name: string) => server.mutations.get(`catalogPhotos:${name}`)!;
const set_ = (name: string, fn: ReturnType<typeof vi.fn>) => server.mutations.set(`catalogPhotos:${name}`, fn);

beforeEach(() => {
  Object.assign(server, {
    photos: [
      photo("a", 13, "front"),
      photo("b", 27, "front", { state: "waiting" }),
      // The back of card 13 arrives after another card: it still joins its front.
      photo("c", 13, "back"),
    ],
    status: "Exhausted",
    reads: [],
    queue: [],
  });
  server.others.clear();
  server.statuses.clear();
  server.loadMore.mockReset();
  server.read.mockReset().mockResolvedValue({ checklists: [ROW], next: null });
  server.one.mockReset().mockResolvedValue({ ...ROW, liveCount: 0, waitingCount: 0 });
  server.mutations.clear();
  set_("approvePhotos", takes((ids) => ({ approved: ids.length, dropped: 0, skipped: 0 })));
  set_("rejectPhotos", takes((ids) => ({ rejected: ids, skipped: 0 })));
  set_("undoRejectPhotos", vi.fn(async () => ({ restored: 1, sideTaken: 0, expired: 0 })));
  set_("approveChecklist", vi.fn(async () => ({ approved: 3, dropped: 0, more: false })));
  set_("rejectChecklist", vi.fn(async () => ({ rejected: 3, more: false, rejectedAt: 111 })));
  set_("undoRejectChecklist", vi.fn(async () => ({ restored: 3, sideTaken: 0, more: false })));
});
afterEach(cleanup);

function Probe() {
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  return (
    <>
      <output aria-label="Page URL">{pathname + search}</output>
      <button type="button" onClick={() => void navigate(-1)}>
        Browser Back
      </button>
    </>
  );
}

const show = async (entry = "/admin/card-requests?kind=photos&open=v1", reactStrictMode = false) => {
  const view = render(
    <MemoryRouter initialEntries={[entry]}>
      <Routes>
        <Route
          path="/admin/card-requests"
          element={
            <>
              <AdminCollectorRequestsPage />
              <Probe />
            </>
          }
        />
      </Routes>
    </MemoryRouter>,
    { reactStrictMode },
  );
  await act(async () => {});
  return view;
};

const url = () => screen.getByRole("status", { name: "Page URL" }).textContent;
const button = (name: string) => screen.getByRole("button", { name });
const press = (name: string) =>
  act(async () => {
    fireEvent.click(button(name));
    // Let a decision's save and the reread after it land.
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
const box = (name: string) => screen.getByRole("checkbox", { name });
const list = () => screen.getByRole("region", { name: "Checklists" });
/** What the status line shows (its live region speaks a frame later). */
const said = (words: string) => waitFor(() => expect(screen.getAllByText(words).length).toBeGreaterThan(0));

describe("the view in the URL", () => {
  it("is a chip of its own that pushes, with no Resolved switch and no request queue", async () => {
    await show("/admin/card-requests?kind=photos");
    expect(within(screen.getByRole("radiogroup", { name: "Show" })).getByRole("radio", { name: "Shared photos", checked: true })).toBeTruthy();
    expect(screen.queryByRole("switch")).toBeNull();
    expect(server.queue).toEqual([]);
    const row = within(list()).getByRole("button", { name: /2024 Topps Chrome Gold Refractor/ });
    expect(row.textContent).toContain("Baseball");
    expect(row.textContent).toContain("2 live, 1 waiting");
    expect(screen.getByText("Pick a checklist to review its photos.")).toBeTruthy();

    await act(async () => void fireEvent.click(row));
    expect(url()).toBe("/admin/card-requests?kind=photos&open=v1");
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 3, name: "2024 Topps Chrome Gold Refractor" }));

    await press("Browser Back");
    expect(url()).toBe("/admin/card-requests?kind=photos");
    await waitFor(() => expect(document.activeElement).toBe(list()));
  });

  it("reads the list on demand, says when there is nothing, and reads past an empty page", async () => {
    server.read
      .mockResolvedValueOnce({ checklists: [], next: "v0" })
      .mockResolvedValue({ checklists: [], next: null });
    await show("/admin/card-requests?kind=photos");
    expect(server.reads).toEqual([{}, { after: "v0" }]);
    expect(screen.getByText("No shared photos to review. Nice.")).toBeTruthy();
  });

  it("shows more checklists, and says a failed read with a way to try again", async () => {
    server.read.mockRejectedValueOnce(new Error("no"));
    await show("/admin/card-requests?kind=photos");
    expect(screen.getByRole("alert").textContent).toBe("Couldn't load the photos.");

    server.read.mockImplementation(async (args: { after?: string }) =>
      args.after
        ? { checklists: [{ ...ROW, checklistId: "v2", liveCount: 1000, more: true }], next: null }
        : { checklists: [ROW], next: "v1" },
    );
    button("Try again").focus();
    await press("Try again");
    expect(within(list()).getAllByRole("listitem")).toHaveLength(1);
    expect(document.activeElement).toBe(list());
    button("Show more checklists").focus();
    await press("Show more checklists");
    expect(document.activeElement).toBe(list());
    expect(within(list()).getAllByRole("listitem")).toHaveLength(2);
    expect(list().textContent).toContain("1000 live, 1 waiting, and more");
    expect(screen.queryByRole("button", { name: "Show more checklists" })).toBeNull();
  });
});

describe("a checklist's photos", () => {
  it("puts a card's front and back together, each saying whether it is live or waiting", async () => {
    const view = await show();
    const tiles = within(screen.getByRole("list", { name: "Photos to review" }))
      .getAllByRole("list")
      .map((ul) => ul.getAttribute("aria-label"));
    expect(tiles).toEqual(["Photos of #13 Player 13", "Photos of #27 Player 27"]);
    const first = screen.getByRole("list", { name: "Photos of #13 Player 13" });
    expect(within(first).getAllByRole("checkbox").map((c) => c.getAttribute("aria-label"))).toEqual([
      "Select front of #13 Player 13",
      "Select back of #13 Player 13",
    ]);
    expect(screen.getAllByText("Gold Refractor")).toHaveLength(2);
    expect(screen.getAllByText("Live now")).toHaveLength(2);
    expect(screen.getByText("Waiting", { selector: "span" })).toBeTruthy();
    expect(screen.getByRole("link", { name: /Front of #13 Player 13/ }).getAttribute("href")).toBe(
      "https://photos.invalid/a.jpg",
    );
    await expectAccessibleInBothModes(view.container, { label: "shared photos, a checklist open" });
  });

  it("says which is which when two copies of one card read the same", async () => {
    server.photos = [photo("a", 13, "front"), photo("d", 13, "front", { pairKey: "c13:other" })];
    await show();
    expect(screen.getAllByRole("heading", { level: 4 }).map((h) => h.textContent)).toEqual([
      "#13 Player 13 (1 of 2)",
      "#13 Player 13 (2 of 2)",
    ]);
    expect(screen.getByRole("list", { name: "Photos of #13 Player 13 (2 of 2)" })).toBeTruthy();
    expect(button("Approve front of #13 Player 13 (1 of 2)")).toBeTruthy();
    expect(button("Reject front of #13 Player 13 (2 of 2)")).toBeTruthy();
  });

  it("approves one photo, rereads the counts, and moves the keyboard to the next photo", async () => {
    await show();
    const reads = server.reads.length;
    button("Approve front of #13 Player 13").focus();
    await press("Approve front of #13 Player 13");
    expect(mutation("approvePhotos")).toHaveBeenCalledWith({ photoIds: ["a"] });
    await said("Approved 1 photo.");
    expect(server.reads.length).toBeGreaterThan(reads);
    // The back of card 13 is now first in the list.
    expect(document.activeElement).toBe(box("Select back of #13 Player 13"));
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  });

  it("rejects one photo with Undo, and says what Undo could not put back", async () => {
    set_("undoRejectPhotos", vi.fn(async () => ({ restored: 0, sideTaken: 1, expired: 0 })));
    await show();
    await press("Reject front of #27 Player 27");
    expect(mutation("rejectPhotos")).toHaveBeenCalledWith({ photoIds: ["b"] });
    await said("Rejected 1 photo.");
    await press("Undo");
    expect(mutation("undoRejectPhotos")).toHaveBeenCalledWith({ photoIds: ["b"] });
    await said("1 stayed off: that side has a new photo.");
  });

  it("keeps Undo just before the photos, says how to undo, and leaves the keyboard beside it", async () => {
    await show();
    button("Reject front of #13 Player 13").focus();
    await press("Reject front of #13 Player 13");
    // Not the next photo's box: that can be many Shift+Tabs from Undo.
    expect(document.activeElement).toBe(box("Select all shown"));
    const photosList = screen.getByRole("list", { name: "Photos to review" });
    expect(button("Undo").compareDocumentPosition(photosList) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await waitFor(() =>
      expect(screen.getAllByRole("status").map((s) => s.textContent)).toContain(
        "Rejected 1 photo. Press Ctrl+Z or Command+Z to undo.",
      ),
    );
    await said("Rejected 1 photo.");
  });

  it("leaves Ctrl+Z to a field being typed in", async () => {
    await show();
    await press("Reject front of #27 Player 27");
    const field = document.body.appendChild(document.createElement("textarea"));
    await act(async () => void fireEvent.keyDown(field, { key: "z", ctrlKey: true }));
    field.remove();
    expect(mutation("undoRejectPhotos")).not.toHaveBeenCalled();
  });

  it("names a photo's button by what it is doing while it saves", async () => {
    set_("approvePhotos", vi.fn(() => new Promise(() => {})));
    set_("rejectPhotos", vi.fn(() => new Promise(() => {})));
    await show();
    await press("Approve front of #13 Player 13");
    expect(button("Approving… front of #13 Player 13").textContent).toBe("Approving…");
    expect(button("Reject front of #13 Player 13")).toBeTruthy();
  });

  it("takes Undo from Ctrl+Z too", async () => {
    await show();
    await press("Reject front of #27 Player 27");
    await act(async () => void fireEvent.keyDown(window, { key: "z", ctrlKey: true }));
    expect(mutation("undoRejectPhotos")).toHaveBeenCalledWith({ photoIds: ["b"] });
    await said("Put back 1 photo.");
  });

  it("sends a selection over 50 in batches, and says what was dropped and skipped", async () => {
    const many = MAX_REVIEW_PHOTOS_PER_CALL + 2;
    server.photos = Array.from({ length: many }, (_, i) => photo(`x${i}`, i + 1, "front"));
    set_("approvePhotos", takes((ids) => ({ approved: ids.length - 1, dropped: 1, skipped: 0 })));
    await show();
    expect(button("Approve selected").getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(box("Select all shown"));
    await press(`Approve selected (${many})`);
    expect(mutation("approvePhotos").mock.calls.map(([a]) => a.photoIds.length)).toEqual([MAX_REVIEW_PHOTOS_PER_CALL, 2]);
    await said(`Approved ${many - 2} photos. 2 not added: the side already has a photo, or this one can't be used any more.`);
  });

  it("rejects only the photos picked, and Undo puts back exactly those", async () => {
    await show();
    fireEvent.click(box("Select front of #13 Player 13"));
    fireEvent.click(box("Select front of #27 Player 27"));
    expect((box("Select all shown") as HTMLInputElement).indeterminate).toBe(true);
    await press("Reject selected (2)");
    expect(mutation("rejectPhotos")).toHaveBeenCalledWith({ photoIds: ["a", "b"] });
    expect(document.activeElement).toBe(box("Select all shown"));
    await press("Undo");
    expect(mutation("undoRejectPhotos")).toHaveBeenCalledWith({ photoIds: ["a", "b"] });
  });

  it("asks before rejecting a whole checklist, and Undo puts that pass back", async () => {
    set_("rejectChecklist", vi.fn(async () => ({ rejected: 3, more: true, rejectedAt: 111 })));
    await show();
    // The list's counts are from when the page was read: the question reads its own.
    let answer!: (row: unknown) => void;
    server.one.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    await press("Reject all (3)");
    const dialog = screen.getByRole("dialog", { name: "Reject every photo in this checklist?" });
    expect(dialog.textContent).toContain("never go up. 2024 Topps Chrome Gold Refractor.");
    expect(dialog.textContent).not.toContain("waiting.");
    expect(document.activeElement).toBe(button("Cancel"));
    await act(async () => answer({ ...ROW, liveCount: 4, waitingCount: 7 }));
    expect(server.one).toHaveBeenCalledWith({ checklistId: "v1" });
    expect(dialog.textContent).toContain("2024 Topps Chrome Gold Refractor: 4 live, 7 waiting.");
    await press("Cancel");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(mutation("rejectChecklist")).not.toHaveBeenCalled();

    await press("Reject all (3)");
    await press("Yes, reject all");
    expect(mutation("rejectChecklist")).toHaveBeenCalledWith({ checklistId: "v1" });
    await said("Rejected 3 photos. The rest are finishing in the background.");
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 3 }));
    await press("Undo");
    expect(mutation("undoRejectChecklist")).toHaveBeenCalledWith({ checklistId: "v1", rejectedAt: 111 });
    await said("Put back 3 photos.");
  });

  it("keeps the dialog open and says why when the whole reject fails", async () => {
    set_("rejectChecklist", vi.fn(async () => Promise.reject(new Error("Nope."))));
    await show();
    await press("Reject all (3)");
    await press("Yes, reject all");
    expect(within(screen.getByRole("dialog")).getByRole("alert").textContent).toBe("Couldn't reject. Nope.");
  });

  it("approves a whole checklist without asking", async () => {
    await show();
    button("Approve all (3)").focus();
    await press("Approve all (3)");
    expect(mutation("approveChecklist")).toHaveBeenCalledWith({ checklistId: "v1" });
    await said("Approved 3 photos.");
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 3 }));
  });

  it("says why an approve failed and keeps the photos", async () => {
    set_("approvePhotos", vi.fn(async () => Promise.reject(new Error("Nope."))));
    await show();
    await press("Approve front of #13 Player 13");
    await said("Couldn't approve. Nope.");
    expect(button("Approve front of #13 Player 13")).toBeTruthy();
  });

  it("says when nothing is left and no other is listed, keeping the checklist's name, and leads back to the list", async () => {
    await show("/admin/card-requests?kind=photos&open=v1");
    server.read.mockResolvedValue({ checklists: [], next: null });
    await change([]);
    expect(screen.getByText("Nothing left to review here. Nice.")).toBeTruthy();
    expect(screen.getByRole("heading", { level: 3, name: "2024 Topps Chrome Gold Refractor" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Approve all/ })).toBeNull();
    await press("Back to the list");
    expect(url()).toBe("/admin/card-requests?kind=photos");
  });

  it("reads an open checklist the list does not hold by its id, for its title, sport and counts", async () => {
    server.read.mockResolvedValue({ checklists: [], next: null });
    server.one.mockResolvedValue({ ...ROW, checklistId: "v9", liveCount: 4, waitingCount: 2 });
    server.photos = [];
    await show("/admin/card-requests?kind=photos&open=v9");
    expect(server.one).toHaveBeenCalledWith({ checklistId: "v9" });
    expect(screen.getByRole("heading", { level: 3, name: "2024 Topps Chrome Gold Refractor" })).toBeTruthy();
    expect(screen.getByText("Baseball, 4 live, 2 waiting")).toBeTruthy();
  });

  it("shows an emptied checklist's sport and counts, and never reads one the list holds", async () => {
    await show();
    expect(server.one).not.toHaveBeenCalled();
    server.read.mockResolvedValue({ checklists: [], next: null });
    await press("Approve all (3)");
    await change([]);
    await waitFor(() => expect(screen.getByText("Baseball, 0 live, 0 waiting")).toBeTruthy());
    expect(server.one).toHaveBeenCalledWith({ checklistId: "v1" });
  });

  it("keeps reading until a page's worth is in, then more on the button", async () => {
    server.status = "CanLoadMore";
    await show();
    expect(server.loadMore).toHaveBeenCalledWith(PHOTO_PAGE);
    server.loadMore.mockClear();
    await change(
      Array.from({ length: PHOTO_PAGE }, (_, i) => photo(`x${i}`, i + 1, "front")),
      "CanLoadMore",
    );
    expect(server.loadMore).not.toHaveBeenCalled();
    await press("Show more photos");
    expect(server.loadMore).toHaveBeenCalledWith(PHOTO_PAGE);
  });

  it("names how many photos a whole-checklist button takes, with a + when the count is capped", async () => {
    server.read.mockResolvedValue({ checklists: [{ ...ROW, liveCount: 600, waitingCount: 400, more: true }], next: null });
    server.status = "CanLoadMore";
    await show();
    expect(button("Approve all (1000+)")).toBeTruthy();
    expect(button("Reject all (1000+)")).toBeTruthy();
    // Every page in: the photos on screen are the count.
    await change([photo("a", 13, "front")]);
    expect(button("Approve all (1)")).toBeTruthy();
  });

  it("tags a waiting photo whose side is taken, and one added by hand", async () => {
    server.photos = [
      photo("a", 13, "front", { state: "waiting", sideTaken: true, byHand: true }),
      photo("c", 13, "back", { state: "waiting", sideTaken: true, byHand: false }),
    ];
    const view = await show();
    const describedBy = (name: string) =>
      box(name)
        .getAttribute("aria-describedby")!
        .split(" ")
        .map((id) => document.getElementById(id)!.textContent)
        .join(" ");
    expect(describedBy("Select front of #13 Player 13")).toBe("Waiting, added by hand Front already has a photo");
    expect(describedBy("Select back of #13 Player 13")).toBe("Waiting Back already has a photo");
    await expectAccessibleInBothModes(view.container, { label: "shared photos, waiting with a side taken" });
  });

  it("queues another photo's decision made during a save, and runs them in order", async () => {
    const answers: (() => void)[] = [];
    const slow = <T,>(answer: (ids: string[]) => T) => {
      const now = takes(answer);
      return vi.fn(
        (args: { photoIds: string[] }) =>
          new Promise<T>((resolve) => answers.push(() => void now(args).then(resolve))),
      );
    };
    set_("approvePhotos", slow((ids) => ({ approved: ids.length, dropped: 0, skipped: 0 })));
    set_("rejectPhotos", slow((ids) => ({ rejected: ids, skipped: 0 })));
    await show();

    await press("Approve front of #13 Player 13");
    // The photo being saved takes no second decision; bulk actions wait.
    await press("Reject front of #13 Player 13");
    expect(button("Approve all (3)").getAttribute("aria-disabled")).toBe("true");
    expect(button("Reject front of #27 Player 27").getAttribute("aria-disabled")).toBeNull();
    await press("Reject front of #27 Player 27");
    expect(button("Rejecting… front of #27 Player 27").getAttribute("aria-disabled")).toBe("true");
    await press("Approve back of #13 Player 13");
    expect(mutation("rejectPhotos")).not.toHaveBeenCalled();

    for (let i = 0; i < 3; i++) {
      await act(async () => {
        answers.shift()!();
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    }
    expect(mutation("approvePhotos").mock.calls.map(([a]) => a.photoIds)).toEqual([["a"], ["c"]]);
    expect(mutation("rejectPhotos").mock.calls.map(([a]) => a.photoIds)).toEqual([["b"]]);
    expect(mutation("rejectPhotos").mock.invocationCallOrder[0]).toBeLessThan(
      mutation("approvePhotos").mock.invocationCallOrder[1],
    );
    expect(screen.getByText("Nothing left to review here. Nice.")).toBeTruthy();
  });

  it("leaves the keyboard on another photo it moved to while a decision was saving", async () => {
    let answer = () => {};
    const now = takes((ids) => ({ approved: ids.length, dropped: 0, skipped: 0 }));
    set_(
      "approvePhotos",
      vi.fn((args: { photoIds: string[] }) => new Promise((resolve) => (answer = () => void now(args).then(resolve)))),
    );
    await show();
    button("Approve front of #13 Player 13").focus();
    await press("Approve front of #13 Player 13");
    box("Select front of #27 Player 27").focus();
    await act(async () => {
      answer();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(screen.queryByRole("button", { name: /Approv.* front of #13 Player 13/ })).toBeNull();
    expect(document.activeElement).toBe(box("Select front of #27 Player 27"));
  });

  it.each(["Approve all (3)", "Reject all (3)"])(
    "rereads the counts once %s has finished in the background",
    async (name) => {
      set_("approveChecklist", vi.fn(async () => ({ approved: 3, dropped: 0, more: true })));
      set_("rejectChecklist", vi.fn(async () => ({ rejected: 3, more: true, rejectedAt: 111 })));
      await show();
      const rejecting = name.startsWith("Reject");
      if (rejecting) await press(name);
      // Faked before the pass is asked for, so the looks are timed by this clock.
      vi.useFakeTimers();
      try {
        await act(async () => void fireEvent.click(button(rejecting ? "Yes, reject all" : name)));
        server.one.mockClear();
        server.one.mockResolvedValueOnce({ ...ROW, liveCount: 1, waitingCount: 1 });
        server.one.mockResolvedValue({ ...ROW, liveCount: 1, waitingCount: 0 });
        server.read.mockResolvedValue({ checklists: [{ ...ROW, liveCount: 1, waitingCount: 0 }], next: null });
        const reads = server.reads.length;
        // 1/1, then 1/0, then 1/0 again: the counts have stopped.
        for (let i = 0; i < 3; i++) await act(() => vi.advanceTimersByTimeAsync(SETTLE_MS));
        expect(server.one).toHaveBeenCalledTimes(3);
        expect(server.reads.length).toBe(reads + 1);
        expect(list().textContent).toContain("1 live, 0 waiting");
        await act(() => vi.advanceTimersByTimeAsync(SETTLE_MS * 3));
        expect(server.one).toHaveBeenCalledTimes(3);
      } finally {
        vi.useRealTimers();
      }
    },
  );
});

describe("a finished checklist", () => {
  const bowman = { ...set, name: "Bowman" };
  const NEXT = { ...ROW, checklistId: "v3", set: bowman };
  const ABOVE = { ...ROW, checklistId: "v0", set: bowman };
  const NEXT_NAME = "2024 Bowman Gold Refractor";
  const DONE = "Nothing left to review here. Nice.";

  /** `rows` listed until the open checklist, v1, is finished; `others` hold a photo each. */
  const listed = (...rows: (typeof ROW)[]) => {
    server.read.mockResolvedValue({ checklists: rows, next: null });
    for (const row of rows) {
      if (row.checklistId !== "v1") server.others.set(row.checklistId, [photo(`z-${row.checklistId}`, 5, "front")]);
    }
  };
  const unlisted = (...rows: (typeof ROW)[]) => server.read.mockResolvedValue({ checklists: rows, next: null });
  const heading = () => screen.getByRole("heading", { level: 3 });
  /** What was said of a checklist opening by itself. */
  const announced = () => screen.queryByText(/^Opened /);
  const onNext = (id = "v3") => {
    expect(url()).toBe(`/admin/card-requests?kind=photos&open=${id}`);
    expect(heading().textContent).toBe(NEXT_NAME);
    expect(screen.queryByText(DONE)).toBeNull();
  };

  it("opens the one below by itself, waiting ones listed first", async () => {
    const live = { ...ROW, checklistId: "v2", waitingCount: 0 };
    listed(live, ROW, NEXT);
    await show();
    unlisted(live, NEXT);
    await change([]);
    // v1 was first of the waiting ones: v3 is next, ahead of the live-only v2.
    onNext();
    expect(document.activeElement).toBe(heading());
    expect(announced()).toBeNull();
  });

  it("goes round to one above when none is below", async () => {
    listed(ABOVE, ROW);
    await show();
    unlisted(ABOVE);
    await change([]);
    onNext("v0");
  });

  it("takes the finished one's place in history, so Back skips it and the list is still one step back", async () => {
    listed(ROW, NEXT);
    await show("/admin/card-requests?kind=cards");
    await act(async () => void fireEvent.click(screen.getByRole("radio", { name: "Shared photos" })));
    await act(async () => void fireEvent.click(within(list()).getByRole("button", { name: /Topps Chrome/ })));
    unlisted(NEXT);
    await change([]);
    onNext();
    unlisted();
    server.others.set("v3", []);
    await change([]);
    // The last one: the box, and the way back.
    expect(screen.getByText(DONE)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Next checklist" })).toBeNull();
    expect(url()).toBe("/admin/card-requests?kind=photos&open=v3");
    await press("Back to the list");
    expect(url()).toBe("/admin/card-requests?kind=photos");
    await press("Browser Back");
    expect(url()).toBe("/admin/card-requests?kind=cards");
  });

  it("stays put when it was already empty as it opened", async () => {
    listed(ABOVE, ROW, NEXT);
    server.photos = [];
    await show();
    expect(url()).toBe("/admin/card-requests?kind=photos&open=v1");
    expect(screen.getByText(DONE)).toBeTruthy();
    const next = button("Next checklist");
    expect(next.compareDocumentPosition(button("Back to the list")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await press("Next checklist");
    onNext();
  });

  it("does not offer one finished here as the next while the list still holds it", async () => {
    listed(ABOVE, ROW, NEXT);
    await show();
    server.read.mockRejectedValue(new Error("no"));
    await change([]);
    onNext();
    // One above, already empty as it opens: the first below it in the stale list is the emptied one.
    server.others.set("v0", []);
    await act(async () => void fireEvent.click(within(list()).getAllByRole("button", { name: /Bowman/ })[0]));
    expect(url()).toBe("/admin/card-requests?kind=photos&open=v0");
    await press("Next checklist");
    onNext();
  });

  it("opens another that a later reading lists while the finished box is showing", async () => {
    listed(ROW);
    await show();
    server.read.mockRejectedValue(new Error("no"));
    await change([]);
    expect(screen.getByText(DONE)).toBeTruthy();
    expect(url()).toBe("/admin/card-requests?kind=photos&open=v1");
    server.others.set("v3", [photo("z", 5, "front")]);
    unlisted(NEXT);
    await press("Try again");
    onNext();
  });

  it("moves once the list has answered, with no box in the meantime", async () => {
    let answer!: (page: unknown) => void;
    server.read.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
    server.others.set("v3", [photo("z", 5, "front")]);
    await show();
    await change([]);
    expect(screen.queryByText(DONE)).toBeNull();
    expect(url()).toBe("/admin/card-requests?kind=photos&open=v1");
    await act(async () => answer({ checklists: [NEXT], next: null }));
    onNext();
  });

  it("keeps the notice and its Undo for the one just left, without going back to it", async () => {
    listed(ROW, NEXT);
    await show();
    fireEvent.click(box("Select all shown"));
    await press("Reject selected (3)");
    onNext();
    expect(document.activeElement).toBe(heading());
    await said("Rejected 3 photos.");
    await press("Undo");
    expect(mutation("undoRejectPhotos")).toHaveBeenCalledWith({ photoIds: ["a", "c", "b"] });
    await said("Put back 1 photo.");
    onNext();
  });

  // The photos leave with the live read, which can land before the mutation answers.
  it.each([
    ["approveChecklist", "Approve all (3)", null, "Approved 3 photos.", { approved: 3, dropped: 0, more: false }],
    ["rejectChecklist", "Reject all (3)", "Yes, reject all", "Rejected 3 photos.", { rejected: 3, more: false, rejectedAt: 111 }],
  ] as const)("puts the keyboard on the new heading after %s", async (name, press1, press2, words, answered) => {
    for (const answersFirst of [true, false]) {
      let answer = () => {};
      set_(name, vi.fn(() => new Promise((resolve) => (answer = () => resolve(answered)))));
      listed(ROW, NEXT);
      server.photos = [photo("a", 13, "front"), photo("b", 27, "front"), photo("c", 13, "back")];
      await show();
      button(press1).focus();
      await press(press1);
      if (press2) {
        button(press2).focus();
        await press(press2);
      }
      const settle = () =>
        act(async () => {
          answer();
          await new Promise((resolve) => setTimeout(resolve, 0));
        });
      if (answersFirst) await settle();
      await change([]);
      if (!answersFirst) await settle();
      onNext();
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(document.activeElement).toBe(heading());
      expect(announced()).toBeNull();
      await said(words);
      expect(button("Approve all (1)").getAttribute("aria-disabled")).toBeNull();
      cleanup();
    }
  });

  it("leaves the keyboard on a list row it had moved to", async () => {
    listed(ROW, NEXT);
    await show();
    const row = within(list()).getByRole("button", { name: /Bowman/ });
    row.focus();
    await change([]);
    onNext();
    expect(document.activeElement).toBe(row);
    expect(announced()?.textContent).toBe(`Opened ${NEXT_NAME}.`);
  });

  it("says which one opened when the keyboard stays where it was, and says it again next time", async () => {
    // Reads the same as NEXT, so the second move says the same words.
    const LAST = { ...NEXT, checklistId: "v4" };
    listed(ROW, NEXT, LAST);
    await show();
    button("Browser Back").focus();
    await change([]);
    onNext();
    expect(document.activeElement).toBe(button("Browser Back"));
    const status = screen.getByText(`Opened ${NEXT_NAME}.`);
    expect(status.getAttribute("role")).toBe("status");
    expect(status.className).toContain("sr-only");

    const added: (string | null)[] = [];
    const watch = new MutationObserver((records) => {
      for (const record of records) record.addedNodes.forEach((node) => added.push(node.textContent));
    });
    watch.observe(status, { childList: true });
    server.others.set("v3", []);
    await change([]);
    watch.disconnect();
    expect(url()).toBe("/admin/card-requests?kind=photos&open=v4");
    expect(added).toEqual([`Opened ${NEXT_NAME}.`]);

    // Another one picked by hand: what was said of the last is gone.
    await act(async () => void fireEvent.click(within(list()).getByRole("button", { name: /Topps Chrome/ })));
    expect(announced()).toBeNull();
    // The last one picked again by hand: it isn't said as opened by itself a second time.
    await act(async () => void fireEvent.click(within(list()).getAllByRole("button", { name: /Bowman/ })[1]));
    expect(url()).toBe("/admin/card-requests?kind=photos&open=v4");
    expect(announced()).toBeNull();
  });

  // The app runs in StrictMode, which runs a new review's effects twice.
  it("says nothing when the heading takes the keyboard, in StrictMode too", async () => {
    listed(ROW, NEXT);
    await show(undefined, true);
    (document.activeElement as HTMLElement).blur();
    await change([]);
    onNext();
    expect(document.activeElement).toBe(heading());
    expect(announced()).toBeNull();
  });

  it("does not say an earlier move again when the heading takes the keyboard on a later one", async () => {
    listed(ROW, NEXT);
    await show();
    button("Browser Back").focus();
    await change([]);
    expect(announced()?.textContent).toBe(`Opened ${NEXT_NAME}.`);

    server.photos = [photo("a", 13, "front")];
    await act(async () => void fireEvent.click(within(list()).getByRole("button", { name: /Topps Chrome/ })));
    (document.activeElement as HTMLElement).blur();
    await change([]);
    onNext();
    expect(document.activeElement).toBe(heading());
    expect(announced()).toBeNull();
  });

  it("treats one it had opened as picked by hand when it is picked again", async () => {
    listed(ROW, NEXT);
    await show();
    await change([]);
    onNext();
    await act(async () => void fireEvent.click(within(list()).getByRole("button", { name: /Topps Chrome/ })));
    const row = within(list()).getByRole("button", { name: /Bowman/ });
    row.focus();
    await act(async () => void fireEvent.click(row));
    expect(url()).toBe("/admin/card-requests?kind=photos&open=v3");
    expect(document.activeElement).toBe(heading());
    expect(announced()).toBeNull();
  });

  it("holds Approve all and Reject all until the one it opened has its photos", async () => {
    listed(ROW, NEXT);
    await show();
    server.others.set("v3", []);
    server.statuses.set("v3", "LoadingFirstPage");
    await change([]);
    expect(url()).toBe("/admin/card-requests?kind=photos&open=v3");
    expect(screen.getByText("Loading photos…")).toBeTruthy();
    for (const name of ["Approve all (3)", "Reject all (3)"]) {
      expect(button(name).getAttribute("aria-disabled")).toBe("true");
      await press(name);
    }
    expect(mutation("approveChecklist")).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();

    server.statuses.clear();
    server.others.set("v3", [photo("z", 5, "front")]);
    await change([]);
    expect(button("Reject all (1)").getAttribute("aria-disabled")).toBeNull();
    await press("Approve all (1)");
    expect(mutation("approveChecklist")).toHaveBeenCalledWith({ checklistId: "v3" });
  });

  it("does not go round to one finished here while the list still holds it", async () => {
    listed(ROW, NEXT);
    await show();
    server.read.mockRejectedValue(new Error("no"));
    await change([]);
    onNext();
    server.others.set("v3", []);
    await change([]);
    expect(url()).toBe("/admin/card-requests?kind=photos&open=v3");
    expect(screen.getByText(DONE)).toBeTruthy();
  });

  it("goes round to one finished here once Undo has put its photos back and a later reading lists it", async () => {
    listed(ROW, NEXT);
    await show();
    server.read.mockRejectedValue(new Error("no"));
    fireEvent.click(box("Select all shown"));
    await press("Reject selected (3)");
    onNext();
    unlisted(ROW, NEXT);
    await press("Undo");
    server.others.set("v3", []);
    await change([photo("a", 13, "front")]);
    expect(url()).toBe("/admin/card-requests?kind=photos&open=v1");
    expect(heading().textContent).toBe("2024 Topps Chrome Gold Refractor");
  });

  it.each([
    ["one photo's Reject", ["Reject front of #13 Player 13"], false],
    ["Reject selected", ["Reject selected (1)"], true],
    ["Approve all", ["Approve all (1)"], false],
    ["Reject all", ["Reject all (1)", "Yes, reject all"], false],
  ])("never puts the keyboard back on the finished heading after %s", async (_, presses, selecting) => {
    // The emptied list and the answer land together.
    const clears = <T,>(answered: T) =>
      vi.fn(async () => {
        server.photos = [];
        server.listeners.forEach((l) => l());
        return answered;
      });
    set_("approveChecklist", clears({ approved: 1, dropped: 0, more: false }));
    set_("rejectChecklist", clears({ rejected: 1, more: false, rejectedAt: 111 }));
    listed(ROW, NEXT);
    server.photos = [photo("a", 13, "front")];
    await show();
    const focus = vi.spyOn(heading(), "focus");
    if (selecting) fireEvent.click(box("Select all shown"));
    for (const name of presses) {
      button(name).focus();
      await press(name);
    }
    onNext();
    expect(focus).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(heading());
  });

  it("keeps the keyboard in the list when the row it was on goes", async () => {
    listed(ROW, NEXT);
    await show();
    within(list()).getByRole("button", { name: /Topps Chrome/ }).focus();
    unlisted(NEXT);
    await change([]);
    await act(async () => {});
    onNext();
    expect(document.activeElement).toBe(list());
  });
});
