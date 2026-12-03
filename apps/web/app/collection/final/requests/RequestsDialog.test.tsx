/**
 * NEO-361 — the real "Can't find it?" dialog: the card form says what is
 * missing instead of sending, sends what was asked with the checklist picked
 * or typed, and "My requests" is a link to /requests (NEO-720; the list and its
 * withdraw confirm live there). The server half is collectionRequests.test.ts;
 * E2E proves it live.
 */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installFakeXhr } from "@/lib/testing/fake-xhr";
import { EMPTY_DRILL } from "../catalog/drill";

const calls = vi.hoisted(() => [] as { name: string; args: unknown }[]);
const answers = vi.hoisted(() => new Map<string, unknown>());

vi.mock("convex/react", async () => {
  const { getFunctionName } = await import("convex/server");
  return {
    useQuery: (ref: never, args: unknown) => (args === "skip" ? undefined : answers.get(getFunctionName(ref))),
    useMutation: (ref: never) => async (args: unknown) => {
      const name = getFunctionName(ref);
      calls.push({ name, args });
      const answer = answers.get(name);
      return typeof answer === "function" ? answer(args) : answer;
    },
  };
});

const DRILL: Record<string, { id: string; name: string; hasChildren: boolean; variantId?: string }[]> = {
  sport: [{ id: "sp", name: "Football", hasChildren: true }],
  year: [{ id: "yr", name: "1996", hasChildren: true }],
  brand: [{ id: "br", name: "Playoff", hasChildren: true }],
  set: [{ id: "st", name: "Contenders", hasChildren: true }],
  variantType: [{ id: "base", name: "Base", hasChildren: false, variantId: "base" }],
};

vi.mock("../data/store", () => ({
  useDrill: (level: string | null) => (level ? DRILL[level] : undefined),
  useCard: () => undefined,
  writeErrorMessage: (e: unknown) => (e instanceof Error ? e.message : "Something went wrong."),
}));

import RequestsDialog from "./RequestsDialog";

function open(tab: "card" | "set" = "card") {
  return render(
    <MemoryRouter>
    <RequestsDialog
      searched="contenders white"
      drill={{ ...EMPTY_DRILL, sport: "sp", year: "yr", brand: "br", set: "st", type: "base" }}
      initialTab={tab}
      onHave={() => {}}
      onClose={() => {}}
    />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  calls.length = 0;
  answers.clear();
  answers.set("collectionRequests:mySets", []);
  answers.set("collectionRequests:requestCard", { requestId: "r1", privateCardId: "p1" });
});

describe("Request a card", () => {
  it("says what's missing rather than sending", async () => {
    open();
    const form = screen.getByRole("form", { name: "Request a card" });
    fireEvent.change(within(form).getByLabelText("Card number"), { target: { value: "41" } });
    fireEvent.click(within(form).getByRole("button", { name: "Send request" }));
    expect((await within(form).findByRole("alert")).textContent).toBe("Add the player.");
    expect(calls).toEqual([]);
  });

  it("starts on the collector's checklist and sends it, with the search they ran", async () => {
    open();
    const form = screen.getByRole("form", { name: "Request a card" });
    expect((within(form).getByLabelText("Set") as HTMLSelectElement).value).toBe("st");
    expect((within(form).getByLabelText("Checklist") as HTMLSelectElement).value).toBe("base");
    fireEvent.change(within(form).getByLabelText("Card number"), { target: { value: "#41" } });
    fireEvent.change(within(form).getByLabelText("Player"), { target: { value: "Reggie White" } });
    fireEvent.click(within(form).getByRole("button", { name: "Send request" }));
    await waitFor(() =>
      expect(within(form).getAllByRole("status").some((s) => s.textContent?.includes("Sent #41 Reggie White."))).toBe(true),
    );
    expect(calls).toEqual([
      {
        name: "collectionRequests:requestCard",
        args: { setId: "st", variantId: "base", searched: "contenders white", cardNumber: "#41", player: "Reggie White" },
      },
    ]);
  });

  it("sends a checklist the set doesn't list by its typed name", async () => {
    open();
    const form = screen.getByRole("form", { name: "Request a card" });
    fireEvent.change(within(form).getByLabelText("Checklist"), { target: { value: "__typed" } });
    fireEvent.change(within(form).getByLabelText("Which checklist?"), { target: { value: "Gold Foil" } });
    fireEvent.change(within(form).getByLabelText("Card number"), { target: { value: "41" } });
    fireEvent.change(within(form).getByLabelText("Player"), { target: { value: "Reggie White" } });
    fireEvent.click(within(form).getByRole("button", { name: "Send request" }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0].args).toMatchObject({ setId: "st", variantName: "Gold Foil" });
    expect(calls[0].args).not.toHaveProperty("variantId");
  });
});

describe("Request a card's photos (NEO-431)", () => {
  const jpeg = (name = "card.jpg") => new File(["x"], name, { type: "image/jpeg" });
  const pick = (form: HTMLElement, side: "Front" | "Back", file: File) =>
    fireEvent.change(within(form).getByLabelText(`${side} photo file`), { target: { files: [file] } });
  const fill = (form: HTMLElement) => {
    fireEvent.change(within(form).getByLabelText("Card number"), { target: { value: "41" } });
    fireEvent.change(within(form).getByLabelText("Player"), { target: { value: "Reggie White" } });
  };
  let n = 0;
  beforeEach(() => {
    n = 0;
    URL.createObjectURL = vi.fn(() => `blob:request-${++n}`);
    URL.revokeObjectURL = vi.fn();
  });
  afterEach(() => vi.unstubAllGlobals());

  it("holds them, uploads nothing until Send, then sends both and clears the box", async () => {
    const xhrs = installFakeXhr((xhr) =>
      queueMicrotask(() => xhr.respond(200, JSON.stringify({ storageId: `st${xhrs.all.length}` }))),
    );
    answers.set("collectionRequests:generateUploadUrl", "https://upload.example/1");
    open();
    const form = screen.getByRole("form", { name: "Request a card" });
    const box = within(form).getByRole("region", { name: /^Photos of / });
    expect(box.textContent).toContain("Stashed here until you send the request.");
    expect(box.textContent).not.toContain("Saved as soon as");
    pick(form, "Front", jpeg());
    pick(form, "Back", jpeg());
    await within(box).findByRole("img", { name: /^Back of this card/ });
    expect(xhrs.all).toHaveLength(0);
    expect(calls).toEqual([]);

    fill(form);
    fireEvent.click(within(form).getByRole("button", { name: "Send request" }));
    await waitFor(() => expect(calls.some((c) => c.name === "collectionRequests:requestCard")).toBe(true));
    expect(xhrs.all).toHaveLength(2);
    expect(calls.find((c) => c.name === "collectionRequests:requestCard")?.args).toMatchObject({
      frontImageId: "st1",
      backImageId: "st2",
    });
    await waitFor(() => expect(within(form).getByText("No front photo yet")).toBeTruthy());
    expect(within(form).getByText("No back photo yet")).toBeTruthy();
    expect(within(form).getByRole("region", { name: /^Photos of / }).querySelector('[role="status"]')?.textContent).toBe("");
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:request-1");
  });

  it("turns away what photoProblem turns away, in the form's own alert, and a good pick clears it", async () => {
    open();
    const form = screen.getByRole("form", { name: "Request a card" });
    pick(form, "Front", new File(["x"], "list.pdf", { type: "application/pdf" }));
    expect(within(form).getByRole("alert").textContent).toMatch(/isn't a photo/);
    expect(within(form).getByText("No front photo yet")).toBeTruthy();

    pick(form, "Front", new File([new Uint8Array(10 * 1024 * 1024 + 1)], "huge.jpg", { type: "image/jpeg" }));
    expect(within(form).getByRole("alert").textContent).toMatch(/over 10 MB/);

    pick(form, "Front", jpeg());
    expect(within(form).getByRole("alert").textContent).toBe("");
    await within(form).findByRole("img", { name: /^Front of this card/ });
  });

  it("while it sends, the box only mentions photos when there are some", async () => {
    let answer: (value: unknown) => void = () => {};
    answers.set("collectionRequests:requestCard", () => new Promise((resolve) => (answer = resolve)));
    open();
    const form = screen.getByRole("form", { name: "Request a card" });
    const box = within(form).getByRole("region", { name: /^Photos of / });
    fill(form);
    fireEvent.click(within(form).getByRole("button", { name: "Send request" }));
    await waitFor(() => expect(within(box).getByRole("status").textContent).toBe("Sending…"));
    await act(async () => answer({ requestId: "r1", privateCardId: "p1" }));
    // A sent request starts the box over, so this is a new one.
    await waitFor(() => expect(within(within(form).getByRole("region", { name: /^Photos of / })).getByRole("status").textContent).toBe(""));
  });

  it("while it sends with a photo, the box says the photos are going", async () => {
    installFakeXhr((xhr) => queueMicrotask(() => xhr.respond(200, JSON.stringify({ storageId: "st1" }))));
    answers.set("collectionRequests:generateUploadUrl", "https://upload.example/1");
    let answer: (value: unknown) => void = () => {};
    answers.set("collectionRequests:requestCard", () => new Promise((resolve) => (answer = resolve)));
    open();
    const form = screen.getByRole("form", { name: "Request a card" });
    const box = within(form).getByRole("region", { name: /^Photos of / });
    pick(form, "Front", jpeg());
    await within(box).findByRole("img", { name: /^Front of this card/ });
    fill(form);
    fireEvent.click(within(form).getByRole("button", { name: "Send request" }));
    await waitFor(() => expect(within(box).getByRole("status").textContent).toBe("Sending your photos…"));
    await act(async () => answer({ requestId: "r1", privateCardId: "p1" }));
  });

  it("offers its own accepted types", () => {
    open();
    const form = screen.getByRole("form", { name: "Request a card" });
    const input = within(form).getByLabelText("Front photo file") as HTMLInputElement;
    expect(input.accept).toBe("image/jpeg,image/png,image/webp,image/heic,image/heif");
  });
});

describe("Request a set", () => {
  it("sends the set, then opens Request a card on it", async () => {
    answers.set("collectionRequests:requestSet", { requestId: "r2", privateSetId: "ps9" });
    answers.set("collectionRequests:mySets", [
      { _id: "ps9", requestId: "r2", status: "waiting", sport: null, year: "1986", brand: "Topps", name: "Traded" },
    ]);
    open("set");
    const form = screen.getByRole("form", { name: "Request a set" });
    fireEvent.change(within(form).getByLabelText("Year"), { target: { value: "1986" } });
    fireEvent.change(within(form).getByLabelText("Brand"), { target: { value: "Topps" } });
    fireEvent.change(within(form).getByLabelText("Set"), { target: { value: "Traded" } });
    fireEvent.click(within(form).getByRole("button", { name: "Send request" }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toEqual({
      name: "collectionRequests:requestSet",
      args: { sportId: "sp", year: "1986", brand: "Topps", name: "Traded", searched: "contenders white" },
    });
    fireEvent.click(await within(form).findByRole("button", { name: "Add a card from it" }));
    const tab = screen.getByRole("tab", { name: "Request a card" });
    expect(tab.getAttribute("aria-selected")).toBe("true");
    await waitFor(() => expect(document.activeElement).toBe(tab));
    const cardForm = screen.getByRole("form", { name: "Request a card" });
    expect((within(cardForm).getByLabelText("Set you asked for") as HTMLSelectElement).value).toBe("ps9");
  });

  it("takes the keyboard to the first field left empty", () => {
    open("set");
    const form = screen.getByRole("form", { name: "Request a set" });
    fireEvent.click(within(form).getByRole("button", { name: "Send request" }));
    const year = within(form).getByLabelText("Year");
    expect(document.activeElement).toBe(year);
    expect(year.getAttribute("aria-invalid")).toBe("true");
    expect(within(form).getByRole("alert").textContent).toBe("Add the year.");
  });
});

describe("My requests link (NEO-720)", () => {
  it("is a link to /requests beside the two ask tabs, not a third tab", () => {
    open();
    expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual(["Request a card", "Request a set"]);
    expect(screen.getByRole("link", { name: "My requests" }).getAttribute("href")).toBe("/requests");
  });

  it("a card send offers Open request on the request it made", async () => {
    open();
    const form = screen.getByRole("form", { name: "Request a card" });
    fireEvent.change(within(form).getByLabelText("Card number"), { target: { value: "41" } });
    fireEvent.change(within(form).getByLabelText("Player"), { target: { value: "Reggie White" } });
    fireEvent.click(within(form).getByRole("button", { name: "Send request" }));
    const link = await screen.findByRole("link", { name: "Open request" });
    expect(link.getAttribute("href")).toBe("/requests?request=r1");
  });
});
