import { describe, expect, it, vi } from "vitest";
import {
  createTakeDownQueue,
  isTakeDownDeclined,
  takeDownDataOf,
  takeDownWords,
  writeWithTakeDown,
  type ListingComesDownData,
  type TakeDownArgs,
  type TakeDownPrompt,
} from "./take-down";

/**
 * NEO-973 — the client's half of the take-down warning: the refusal read, the
 * write sent again with `takeDown`, the queue of questions, the dialog's words.
 */
const data = (
  platforms: ListingComesDownData["platforms"],
  count = 1,
  over: Partial<ListingComesDownData> = {},
): ListingComesDownData => ({
  code: "LISTING_COMES_DOWN",
  platforms,
  reasons: platforms.map((platform) => ({ platform, reason: "noPhoto" as const, count })),
  message: "eBay listings need a photo, and this is the last one. The listing comes down on the next sync.",
  ...over,
});
const refusal = (d: ListingComesDownData) => Object.assign(new Error("refused"), { data: d });

type Args = TakeDownArgs & { copyId: string };

/** A write that refuses with each of `refusals` in turn, then lands. */
function server(...refusals: unknown[]) {
  const sent: Args[] = [];
  const send = vi.fn(async (args: Args) => {
    sent.push(args);
    const next = refusals[sent.length - 1];
    if (next) throw next;
    return "landed";
  });
  return { send, sent };
}

const prompt = (...answers: boolean[]) => {
  const asked: ListingComesDownData[] = [];
  const landed = vi.fn();
  const p: TakeDownPrompt = {
    ask: async (d) => {
      asked.push(d);
      return answers[asked.length - 1] ?? false;
    },
    landed,
  };
  return { p, asked, landed };
};

describe("writeWithTakeDown", () => {
  it("sends the args untouched, in the same tick, and never asks when the write lands", async () => {
    const { send, sent } = server();
    const { p, asked, landed } = prompt();
    const args: Args = { copyId: "c1" };
    const done = writeWithTakeDown(send, args, p);
    // Before any await: a Convex optimistic update draws with the press.
    expect(send).toHaveBeenCalledTimes(1);
    await expect(done).resolves.toBe("landed");
    expect(sent[0]).toBe(args);
    expect(asked).toEqual([]);
    expect(landed).not.toHaveBeenCalled();
  });

  it("asks, then sends the same args again with takeDown", async () => {
    const { send, sent } = server(refusal(data(["ebay"])));
    const { p, asked, landed } = prompt(true);
    await expect(writeWithTakeDown(send, { copyId: "c1" }, p)).resolves.toBe("landed");
    expect(asked).toEqual([data(["ebay"])]);
    expect(sent).toEqual([{ copyId: "c1" }, { copyId: "c1", takeDown: ["ebay"] }]);
    expect(landed).toHaveBeenCalledTimes(1);
  });

  it("asks again for a platform refused next, and adds it to what was confirmed", async () => {
    const { send, sent } = server(refusal(data(["ebay"])), refusal(data(["myslabs"])));
    const { p, asked } = prompt(true, true);
    await writeWithTakeDown(send, { copyId: "c1" }, p);
    expect(asked.map((a) => a.platforms)).toEqual([["ebay"], ["myslabs"]]);
    expect(sent[2]).toEqual({ copyId: "c1", takeDown: ["ebay", "myslabs"] });
  });

  it("a no sends nothing more and throws the decline", async () => {
    const { send } = server(refusal(data(["ebay"])));
    const { p } = prompt(false);
    const failed = await writeWithTakeDown(send, { copyId: "c1" }, p).catch((e: unknown) => e);
    expect(isTakeDownDeclined(failed)).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("a no to the second question stops there", async () => {
    const { send } = server(refusal(data(["ebay"])), refusal(data(["bsc"])));
    const { p } = prompt(true, false);
    await expect(writeWithTakeDown(send, { copyId: "c1" }, p)).rejects.toThrow("Nothing changed.");
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("a set carried between an action's writes is sent with the first try of the next", async () => {
    const confirmed = new Set<"bsc" | "ebay" | "myslabs">();
    const first = server(refusal(data(["ebay"])));
    const { p, asked } = prompt(true);
    await writeWithTakeDown(first.send, { copyId: "c1" }, p, confirmed);
    const second = server();
    await writeWithTakeDown(second.send, { copyId: "c2" }, p, confirmed);
    expect(second.sent).toEqual([{ copyId: "c2", takeDown: ["ebay"] }]);
    expect(asked).toHaveLength(1);
  });

  it("any other refusal is thrown as it came", async () => {
    const other = Object.assign(new Error("no"), { data: { code: "COMMON_PRICE_NEEDED", message: "x" } });
    const { send } = server(other);
    const { p, asked } = prompt(true);
    await expect(writeWithTakeDown(send, { copyId: "c1" }, p)).rejects.toBe(other);
    expect(asked).toEqual([]);
    expect(takeDownDataOf(other)).toBeNull();
    expect(takeDownDataOf(new Error("plain"))).toBeNull();
    expect(takeDownDataOf(null)).toBeNull();
  });
});

describe("the queue of questions", () => {
  it("asks one at a time, oldest first, and each answer goes to its own question", async () => {
    const queue = createTakeDownQueue<string>();
    queue.attach();
    const one = queue.ask(data(["ebay"]), "a");
    const two = queue.ask(data(["myslabs"]), "b");
    const first = queue.current()!;
    expect(first.origin).toBe("a");
    queue.answer(first.id, false);
    const second = queue.current()!;
    expect(second.origin).toBe("b");
    // A late press on the first question's buttons answers nothing.
    queue.answer(first.id, true);
    expect(queue.current()).toBe(second);
    queue.answer(second.id, true);
    await expect(one).resolves.toBe(false);
    await expect(two).resolves.toBe(true);
    expect(queue.current()).toBeNull();
  });

  it("going away answers no to everything waiting", async () => {
    const queue = createTakeDownQueue<null>();
    const release = queue.attach();
    const one = queue.ask(data(["ebay"]), null);
    const two = queue.ask(data(["bsc"]), null);
    release();
    await expect(one).resolves.toBe(false);
    await expect(two).resolves.toBe(false);
    // With nobody to ask, the answer is no.
    await expect(queue.ask(data(["ebay"]), null)).resolves.toBe(false);
  });
});

describe("the dialog's words", () => {
  it("names one marketplace and one listing", () => {
    expect(takeDownWords(data(["ebay"]))).toEqual({
      title: "Take this off eBay?",
      body: data(["ebay"]).message,
      confirm: "Yes, take it down",
    });
  });

  it("names two marketplaces", () => {
    expect(takeDownWords(data(["ebay", "myslabs"])).title).toBe("Take this off eBay and MySlabs?");
    expect(takeDownWords(data(["bsc", "ebay", "myslabs"])).title).toBe(
      "Take this off BuySportsCards, eBay and MySlabs?",
    );
  });

  it("says these when more than one listing comes down, or there may be more", () => {
    expect(takeDownWords(data(["ebay"], 2))).toMatchObject({
      title: "Take these off eBay?",
      confirm: "Yes, take them down",
    });
    const capped = data(["myslabs"], 1, {
      reasons: [{ platform: "myslabs", reason: "belowMinimum", count: 1, capped: true }],
    });
    expect(takeDownWords(capped).title).toBe("Take these off MySlabs?");
  });
});
