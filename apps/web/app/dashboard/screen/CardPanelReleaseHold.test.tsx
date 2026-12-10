/**
 * NEO-774 — the card panel's held line for a MySlabs card NB may already have
 * listed (`mayBeListed`): "Not on MySlabs? List it" releases the hold. The
 * button is on that one reason only; a refusal shows under it; a release
 * swaps the line for "Queued" and keeps the keyboard.
 */
import { useEffect } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation, useNavigate, type Location, type NavigateFunction } from "react-router";
import { Theme } from "@radix-ui/themes";
import { getDashboard } from "../fake-data";
import CardPanelHost from "./CardPanelHost";

const release = vi.fn();
let here: Location;
let go: NavigateFunction;

/** Where the router is, and a way to step Back, for the history assertions. */
function Probe() {
  const location = useLocation();
  const navigate = useNavigate();
  useEffect(() => {
    here = location;
    go = navigate;
  });
  return null;
}

vi.mock("@clerk/clerk-react", () => ({ useAuth: () => ({ isLoaded: true, isSignedIn: false }) }));
vi.mock("convex/react", () => ({ useMutation: () => release }));

afterEach(() => {
  cleanup();
  release.mockReset();
});

function open(held: string, before: string[] = []) {
  const data = getDashboard();
  const card = data.syncStatus!.problems[0].cards[0].card;
  const entry = `/demo?detail=${encodeURIComponent(card.id)}&side=inventory&held=${held}`;
  render(
    <Theme>
      <MemoryRouter initialEntries={[...before, entry]} initialIndex={before.length}>
        <Probe />
        <Routes>
          <Route path="/demo" element={<CardPanelHost />} />
          <Route path="/start" element={null} />
        </Routes>
      </MemoryRouter>
    </Theme>,
  );
  return card;
}

const NOTICE =
  "Held back from MySlabs: we may have already listed this card there, but never heard back. Check your MySlabs listings first.";

// The panel's code and the demo store it mounts load lazily on first open; open one once here.
beforeAll(async () => {
  open("ebay.noPrice");
  await screen.findByRole("dialog");
  cleanup();
});

describe("List it on a card MySlabs may already have (NEO-774)", () => {
  it("says what it knows and offers the button, which releases that card", async () => {
    release.mockResolvedValue({ ok: true });
    const card = open("myslabs.mayBeListed");
    const panel = await screen.findByRole("dialog");
    expect(within(panel).getByText(NOTICE)).toBeTruthy();
    fireEvent.click(within(panel).getByRole("button", { name: "Not on MySlabs? List it" }));
    await waitFor(() => expect(release).toHaveBeenCalledWith({ cardId: card.id }));
    expect(release).toHaveBeenCalledTimes(1);
    // The line is replaced, not left saying "held back", and the keyboard lands on what replaced it.
    const done = await within(panel).findByText("Queued for MySlabs. It goes up on your next sync.");
    expect(within(panel).queryByText(NOTICE)).toBeNull();
    expect(within(panel).queryByRole("button", { name: "Not on MySlabs? List it" })).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(done.closest("p")));
  });

  it("is a real, focusable button the keyboard can press", async () => {
    release.mockResolvedValue({ ok: true });
    open("myslabs.mayBeListed");
    const panel = await screen.findByRole("dialog");
    const button = within(panel).getByRole("button", { name: "Not on MySlabs? List it" });
    button.focus();
    expect(document.activeElement).toBe(button);
    // A native <button>: Enter and Space click it.
    expect(button.tagName).toBe("BUTTON");
    fireEvent.click(button);
    await within(panel).findByText("Queued for MySlabs. It goes up on your next sync.");
  });

  it("shows the server's own refusal under the button and leaves the line and the button", async () => {
    release.mockResolvedValue({ ok: false, error: "NeonBinder is not holding this card for MySlabs." });
    open("myslabs.mayBeListed");
    const panel = await screen.findByRole("dialog");
    const button = within(panel).getByRole("button", { name: "Not on MySlabs? List it" });
    fireEvent.click(button);
    const alert = await within(panel).findByRole("alert");
    expect(alert.textContent).toBe("NeonBinder is not holding this card for MySlabs.");
    expect(button.getAttribute("aria-describedby")).toBe(alert.id);
    expect(within(panel).getByText(NOTICE)).toBeTruthy();
    // Pressable again once the answer is in.
    expect(button.getAttribute("aria-disabled")).toBeNull();
  });

  it("a call that fails says so, and a second press is ignored while one is running", async () => {
    let finish: (v: unknown) => void = () => {};
    release.mockReturnValueOnce(new Promise((r) => (finish = r)));
    open("myslabs.mayBeListed");
    const panel = await screen.findByRole("dialog");
    const button = within(panel).getByRole("button", { name: "Not on MySlabs? List it" });
    fireEvent.click(button);
    await waitFor(() => expect(button.getAttribute("aria-busy")).toBe("true"));
    fireEvent.click(button);
    expect(release).toHaveBeenCalledTimes(1);
    finish(Promise.reject(new Error("offline")));
    await waitFor(() => expect(within(panel).getByRole("alert").textContent).toBe("That didn't go through. Give it another shot."));
  });

  it("no other held reason has the button, MySlabs' or not", async () => {
    open("myslabs.noPrice");
    const panel = await screen.findByRole("dialog");
    expect(within(panel).getByText(/^Held back from MySlabs: no price yet\./)).toBeTruthy();
    expect(within(panel).queryByRole("button", { name: /List it/ })).toBeNull();
    expect(release).not.toHaveBeenCalled();
  });

  it("says it is busy to a screen reader too: an empty status at rest, 'Queuing it…' while it waits, empty again after", async () => {
    let finish: (v: unknown) => void = () => {};
    release.mockReturnValueOnce(new Promise((r) => (finish = r)));
    open("myslabs.mayBeListed");
    const panel = await screen.findByRole("dialog");
    const button = within(panel).getByRole("button", { name: "Not on MySlabs? List it" });
    // Mounted with the button (so the fill is announced), and silent until then.
    const status = button.parentElement!.querySelector('[role="status"]') as HTMLElement;
    expect(status).toBeTruthy();
    expect(status.textContent).toBe("");
    fireEvent.click(button);
    await waitFor(() => expect(status.textContent).toBe("Queuing it…"));
    // The button keeps its name while busy.
    expect(within(panel).getByRole("button", { name: "Not on MySlabs? List it" })).toBe(button);
    expect(button.getAttribute("aria-busy")).toBe("true");
    finish({ ok: false, error: "A sync is running. Try again in a moment." });
    await waitFor(() => expect(status.textContent).toBe(""));
    expect(button.getAttribute("aria-busy")).toBeNull();
  });

  it("shows the server's 'sync is running' refusal verbatim", async () => {
    release.mockResolvedValue({ ok: false, error: "A sync is running. Try again in a moment." });
    open("myslabs.mayBeListed");
    const panel = await screen.findByRole("dialog");
    fireEvent.click(within(panel).getByRole("button", { name: "Not on MySlabs? List it" }));
    expect((await within(panel).findByRole("alert")).textContent).toBe("A sync is running. Try again in a moment.");
    expect(within(panel).getByText(NOTICE)).toBeTruthy();
  });

  it("takes `held` off the URL in place on release: no new history entry, so Back skips the held line", async () => {
    release.mockResolvedValue({ ok: true });
    open("myslabs.mayBeListed", ["/start"]);
    const panel = await screen.findByRole("dialog");
    expect(new URLSearchParams(here.search).get("held")).toBe("myslabs.mayBeListed");
    fireEvent.click(within(panel).getByRole("button", { name: "Not on MySlabs? List it" }));
    const done = await within(panel).findByText("Queued for MySlabs. It goes up on your next sync.");
    await waitFor(() => expect(new URLSearchParams(here.search).has("held")).toBe(false));
    // The card and the rest of the view stay; only `held` went.
    expect(new URLSearchParams(here.search).get("side")).toBe("inventory");
    expect(new URLSearchParams(here.search).has("detail")).toBe(true);
    // The Queued line outlives the param, and still has the keyboard.
    expect(within(panel).queryByText(NOTICE)).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(done.closest("p")));
    // A replace: one Back goes to the entry before the panel, not to an entry that is the same panel.
    act(() => void go(-1));
    await waitFor(() => expect(here.pathname).toBe("/start"));
  });

  it("the success line is a focus target only: tabindex -1, no status role, so it is not announced twice", async () => {
    release.mockResolvedValue({ ok: true });
    open("myslabs.mayBeListed");
    const panel = await screen.findByRole("dialog");
    fireEvent.click(within(panel).getByRole("button", { name: "Not on MySlabs? List it" }));
    const line = (await within(panel).findByText("Queued for MySlabs. It goes up on your next sync.")).closest("p")!;
    expect(line.getAttribute("tabindex")).toBe("-1");
    expect(line.getAttribute("role")).toBeNull();
    expect(line.querySelector('[role="status"]')).toBeNull();
    // The busy status went with the button; nothing else in the panel is a status for it.
    expect(within(panel).queryByText("Queuing it…")).toBeNull();
  });
});
