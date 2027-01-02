/**
 * What a failed MCP tool call may tell the model (NEO-1188). Only a sentence NB
 * wrote passes; everything here that is not one must become a fixed sentence.
 */
import { ConvexHttpClient } from "convex/browser";
import { ConvexError } from "convex/values";
import { makeFunctionReference } from "convex/server";
import { describe, expect, test } from "vitest";
import { NOTHING_TO_BUILD, NOT_A_NEW_SET, PICK_PARALLEL_SOURCE_FIRST } from "../setUp";
import {
  MAX_REFUSAL_CHARS,
  NOT_ADMIN_TEXT,
  TIMED_OUT_TEXT,
  TOO_LARGE_TEXT,
  TOOL_FAILED_TEXT,
  classifyToolError,
  toolFailure,
} from "./toolError";

const generic = { reason: "failed", text: TOOL_FAILED_TEXT };

describe("a refusal NB wrote passes in its own words", () => {
  test.each([NOTHING_TO_BUILD, NOT_A_NEW_SET, PICK_PARALLEL_SOURCE_FIRST])("%s", (sentence) => {
    expect(classifyToolError(new ConvexError(sentence))).toEqual({ reason: "refused", text: sentence });
  });

  test("the reason of an object that has a code", () => {
    const error = new ConvexError({ code: "CUSTOM_VALUE_INVALID", reason: "That name is too short." });
    expect(classifyToolError(error)).toEqual({ reason: "refused", text: "That name is too short." });
  });

  test("the message of an object that has a code, and none of its other fields", () => {
    const error = new ConvexError({
      code: "PLAYER_NAME_FRAGMENT",
      message: "Pick that player.",
      matches: [{ id: "SECRET_FIELD" }],
      url: "https://internal.example/x",
    });
    expect(classifyToolError(error)).toEqual({ reason: "refused", text: "Pick that player." });
  });

  test("invisible characters go, and a line break is a space", () => {
    const error = new ConvexError("That se\u200Bt is\u202E gone.\nRefresh and try again.\u0000");
    expect(classifyToolError(error).text).toBe("That set is gone. Refresh and try again.");
  });

  test("a very long sentence is capped, without half a character at the end", () => {
    const long = `No. ${"a".repeat(MAX_REFUSAL_CHARS - 5)}\u{1F600}${" more".repeat(100_000)}`;
    const { reason, text } = classifyToolError(new ConvexError(long));
    expect(reason).toBe("refused");
    expect(text).toBe(long.slice(0, MAX_REFUSAL_CHARS - 1));
    expect(text.length).toBeLessThanOrEqual(MAX_REFUSAL_CHARS);
  });
});

describe("nothing else passes", () => {
  test.each([
    ["a URL", "Request to https://secret.example.com/v1/users failed."],
    ["a URL hidden by a zero-width character", "See htt\u200Bps://secret.example.com for more."],
    ["another scheme", "Could not read gs://private-bucket/thing for this set."],
    ["a bare www host", "Ask www.example.com about this."],
    ["a request id", "[Request ID: 4f1c9a] Server Error"],
    ["a request id in words", "It failed, request id 4f1c9a."],
    ["a server error", "Something broke: Server Error"],
    ["an uncaught error", "Uncaught TypeError: x is not a function"],
    ["the client's wrapper", "[CONVEX M(setUp:go)] it did not work"],
    ["a stack on its own lines", "It did not work\n    at handler (convex/setUp.ts)\n"],
    ["a stack on one line", "It did not work at handler (bundle:12:345) here"],
    ["a file and line", "It did not work in convex/setUp.ts:812 today"],
    [
      "a wrapped commit failure",
      "commitCardChecklist: chunk 2 of 3 failed — Documents read from the table changed",
    ],
    ["a machine code", "SELECTOR_ROW_DELETED"],
    ["a machine code with an id", "NAME_TAKEN:k57abc123def"],
    ["a machine code with words after it", "MLB_ID_TAKEN: held by another row"],
    ["one token", "name_too_long"],
    ["an empty string", ""],
    ["only invisible characters", "\u200B\u2060 "],
  ])("%s", (_label, data) => {
    expect(classifyToolError(new ConvexError(data))).toEqual(generic);
  });

  test("a URL past the cap still refuses the whole string", () => {
    const data = `${"word ".repeat(200)}https://secret.example.com`;
    expect(classifyToolError(new ConvexError(data))).toEqual(generic);
  });

  test.each([
    ["an object with no code", { reason: "A sentence with no code." }],
    ["a code that is not a string", { code: 5, message: "A sentence here." }],
    ["a code and no words", { code: "SL_LINKED", matches: ["a b"] }],
    ["words that are not strings", { code: "X", reason: { a: "b c" }, message: ["d e"] }],
    ["a dry run's result", { dryRunResult: { note: "private thing" } }],
    ["an array", ["A sentence in a list."]],
    ["a number", 42],
    ["nothing", null],
    ["a URL in the message", { code: "X", message: "See https://secret.example.com now" }],
  ])("%s", (_label, data) => {
    expect(classifyToolError(new ConvexError(data as never))).toEqual(generic);
  });

  test("a plain Error's message, even one that reads like a sentence", () => {
    expect(classifyToolError(new Error("That set is gone."))).toEqual(generic);
  });

  test("an Error that only looks like a ConvexError", () => {
    const error = Object.assign(new Error("x"), { data: "Upstream said this thing." });
    expect(classifyToolError(error)).toEqual(generic);
  });

  test.each([undefined, null, "a thrown string", 7])("a thrown %s", (thrown) => {
    expect(classifyToolError(thrown)).toEqual(generic);
  });
});

describe("too large and timed out", () => {
  test.each([
    "Too many bytes read in a single function execution (limit: 16777216 bytes).",
    "Too many documents read in a single function execution (limit: 32000).",
    "Too many reads in a single function execution (limit: 4096).",
    "Function tidyWorklist.js:setWorklist return value is too large (actual: 9 MiB, limit: 8 MiB).",
    "Array length is too long (9000 > maximum length 8192).",
  ])("%s", (message) => {
    expect(classifyToolError(new Error(message))).toEqual({ reason: "too_large", text: TOO_LARGE_TEXT });
  });

  test.each([
    new Error("Your request timed out performing too many system operations."),
    new Error("Function execution timed out (maximum duration: 1s)"),
    Object.assign(new Error("This operation was aborted"), { name: "TimeoutError" }),
    // A wrapped one is not shown, and is still named honestly.
    new ConvexError("commitCardChecklist: finalize failed — Your request timed out"),
  ])("%s", (error) => {
    expect(classifyToolError(error)).toEqual({ reason: "timed_out", text: TIMED_OUT_TEXT });
  });

  test("a refusal that says it timed out is still NB's own sentence", () => {
    const sentence = "That eBay hookup timed out. Give it another go.";
    expect(classifyToolError(new ConvexError(sentence))).toEqual({ reason: "refused", text: sentence });
  });
});

describe("toolFailure", () => {
  const plain = new Error("[Request ID: 1] Server Error");

  test("no session is said as such, and nobody is asked", async () => {
    let asked = 0;
    const out = await toolFailure(plain, {
      missing: true,
      isAdmin: async () => {
        asked += 1;
        return false;
      },
    });
    expect(out).toEqual({ reason: "no_session", text: TOOL_FAILED_TEXT });
    expect(asked).toBe(0);
  });

  test("an unexplained failure of a non-admin says so", async () => {
    const out = await toolFailure(plain, { missing: false, isAdmin: async () => false });
    expect(out).toEqual({ reason: "not_admin", text: NOT_ADMIN_TEXT });
  });

  test("an admin, a probe that fails and no probe all keep the fixed sentence", async () => {
    for (const isAdmin of [
      async () => true,
      async () => {
        throw new Error("down");
      },
      undefined,
    ]) {
      expect(await toolFailure(plain, { missing: false, isAdmin })).toEqual(generic);
    }
  });

  test("a refusal is not second-guessed", async () => {
    const out = await toolFailure(new ConvexError(NOTHING_TO_BUILD), {
      missing: false,
      isAdmin: async () => false,
    });
    expect(out).toEqual({ reason: "refused", text: NOTHING_TO_BUILD });
  });
});

describe("through the real loopback client", () => {
  /** A ConvexHttpClient whose deployment answers `body`, as production words a thrown function. */
  const failingCall = async (body: Record<string, unknown>) => {
    const client = new ConvexHttpClient("https://happy-otter-123.convex.cloud", {
      fetch: (async () =>
        new Response(JSON.stringify(body), {
          status: 560,
          headers: { "content-type": "application/json" },
        })) as typeof fetch,
      logger: false,
    });
    try {
      await client.query(makeFunctionReference<"query">("some:fn"), {});
    } catch (error) {
      return classifyToolError(error);
    }
    throw new Error("expected the call to fail");
  };

  test("a ConvexError's data arrives as the refusal; the redacted message does not", async () => {
    const out = await failingCall({
      status: "error",
      errorMessage: "[Request ID: 4f1c9a] Server Error",
      errorData: NOTHING_TO_BUILD,
    });
    expect(out).toEqual({ reason: "refused", text: NOTHING_TO_BUILD });
  });

  test("a plain Error, which carries no data, does not", async () => {
    const out = await failingCall({
      status: "error",
      errorMessage: "[Request ID: 4f1c9a] Server Error",
    });
    expect(out).toEqual(generic);
  });
});
