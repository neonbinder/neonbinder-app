/**
 * NEO-976 — the sharing question: when it opens, what waits for, what
 * each way out records, and where focus goes.
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Id } from "@/convex/_generated/dataModel";
import { expectAccessibleInBothModes } from "@/lib/testing/axe";
import ScanStockPhotoAsk, { ASK_LOOK_MS } from "./ScanStockPhotoAsk";
import { QTY_ATTR } from "./ui";

const server = vi.hoisted(() => ({
  ask: true as boolean | undefined,
  asked: [] as unknown[],
  save: vi.fn(),
}));

vi.mock("@/convex/_generated/api", () => ({
  api: { stockPhotoConsent: { askForRun: "askForRun", set: "set" } },
}));
vi.mock("convex/react", () => ({
  useQuery: (_ref: string, args: unknown) => {
    server.asked.push(args);
    return server.ask;
  },
  useMutation: () => server.save,
}));

// A fresh run per test: a run closed without an answer stays quiet for the rest of the page's life.
let runs = 0;
let RUN = "run0" as Id<"intakeRuns">;
const TITLE = "Share your card photos with the hobby?";
const onError = vi.fn();

function Page({ drawer = false }: { drawer?: boolean }) {
  return (
    <>
      <button type="button">Save</button>
      <input aria-label="Count" {...{ [QTY_ATTR]: "" }} />
      <input aria-label="Notes" />
      {drawer && <div role="dialog" aria-label="Card" />}
      <ScanStockPhotoAsk runId={RUN} onError={onError} />
    </>
  );
}

/** Long enough for two clear looks. */
const wait = () => act(async () => void vi.advanceTimersByTime(ASK_LOOK_MS * 3));
const question = () => screen.queryByRole("dialog", { name: TITLE });
/** The dimmed page behind the question. */
const clickOutside = () => fireEvent.click(question()!.previousElementSibling!);
const field = (name: string) => screen.getByRole<HTMLInputElement>("textbox", { name, hidden: true });
const saveButton = () => screen.getByRole("button", { name: "Save", hidden: true });

beforeEach(() => {
  vi.useFakeTimers();
  RUN = `run${++runs}` as Id<"intakeRuns">;
  server.ask = true;
  server.asked = [];
  server.save.mockReset().mockResolvedValue(null);
  onError.mockReset();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("the sharing question", () => {
  it("asks the server about this run and stays away until it says to", async () => {
    server.ask = false;
    render(<Page />);
    await wait();
    expect(server.asked).toContainEqual({ runId: RUN });
    expect(question()).toBeNull();
  });

  it("opens with focus on its title, so an Enter answers nothing", async () => {
    render(<Page />);
    await wait();
    const title = screen.getByRole("heading", { level: 2, name: TITLE });
    expect(question()).toBeTruthy();
    expect(document.activeElement).toBe(title);
    fireEvent.keyDown(title, { key: "Enter" });
    expect(server.save).not.toHaveBeenCalled();
    await act(async () => {
      vi.useRealTimers();
      await expectAccessibleInBothModes(document.body, { label: "sharing question" });
    });
  });

  it("records yes with the run, closes, and puts focus back", async () => {
    render(<Page />);
    saveButton().focus();
    await wait();
    fireEvent.click(screen.getByRole("button", { name: "Yes, share them" }));
    expect(server.save).toHaveBeenCalledWith({ allowed: true, runId: RUN });
    expect(question()).toBeNull();
    expect(document.activeElement).toBe(saveButton());
    // Asked once, however long the server takes to say so.
    await wait();
    expect(question()).toBeNull();
  });

  it("records no on No thanks", async () => {
    render(<Page />);
    await wait();
    fireEvent.click(screen.getByRole("button", { name: "No thanks" }));
    expect(server.save).toHaveBeenCalledWith({ allowed: false });
    expect(question()).toBeNull();
  });

  it.each([
    ["Escape", () => fireEvent.keyDown(screen.getByRole("heading", { name: TITLE }), { key: "Escape" })],
    ["a click outside", () => clickOutside()],
  ])("answers nothing on %s: gone for this run, asked again on the next", async (_, close) => {
    const first = render(<Page />);
    saveButton().focus();
    await wait();
    act(() => void close());
    expect(question()).toBeNull();
    expect(document.activeElement).toBe(saveButton());
    await wait();
    expect(question()).toBeNull();
    // Away to another tab and back, the same run.
    first.unmount();
    const again = render(<Page />);
    await wait();
    expect(question()).toBeNull();
    again.unmount();
    RUN = `${RUN}-next` as Id<"intakeRuns">;
    render(<Page />);
    await wait();
    expect(question()).toBeTruthy();
    expect(server.save).not.toHaveBeenCalled();
  });

  it("hands a failed answer to the screen", async () => {
    const failed = new Error("no");
    server.save.mockRejectedValueOnce(failed);
    render(<Page />);
    await wait();
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "No thanks" })));
    expect(onError).toHaveBeenCalledWith(failed);
  });

  it("waits while another dialog is open", async () => {
    const view = render(<Page drawer />);
    await wait();
    expect(question()).toBeNull();
    view.rerender(<Page />);
    await wait();
    expect(question()).toBeTruthy();
  });

  it("waits while the collector types, and opens once they leave the field", async () => {
    render(<Page />);
    field("Notes").focus();
    await wait();
    expect(question()).toBeNull();
    act(() => saveButton().focus());
    await wait();
    expect(question()).toBeTruthy();
  });

  it("starts the quiet wait again at any key, so it never lands under someone tabbing", async () => {
    render(<Page />);
    for (let i = 0; i < 6; i++) {
      fireEvent.keyDown(saveButton(), { key: "Tab" });
      await act(async () => void vi.advanceTimersByTime(ASK_LOOK_MS));
    }
    expect(question()).toBeNull();
    await wait();
    expect(question()).toBeTruthy();
  });

  it("opens over a Count the save put focus in, and gives focus back to it", async () => {
    render(<Page />);
    field("Count").focus();
    await wait();
    expect(question()).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "No thanks" }));
    expect(document.activeElement).toBe(field("Count"));
  });

  it("waits while a Count is being typed in", async () => {
    render(<Page />);
    field("Count").focus();
    fireEvent.input(field("Count"), { target: { value: "3" } });
    await wait();
    expect(question()).toBeNull();
    act(() => field("Count").blur());
    await wait();
    expect(question()).toBeTruthy();
  });
});
