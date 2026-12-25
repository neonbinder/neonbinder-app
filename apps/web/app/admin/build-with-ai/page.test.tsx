/**
 * NEO-972 — /admin/build-with-ai: the address comes from the server and can be
 * copied, its loading and not-set-up states say so, and both apps' steps show
 * whatever the address does.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { expectAccessibleInBothModes } from "@/lib/testing/axe";

const ADDRESS = "https://mcp.example.com/mcp";
const CHECK_PROMPT = "List your NeonBinder tools, then show me the sets to build.";

const server = vi.hoisted(() => ({
  answer: undefined as { address: string | null } | undefined,
  asked: [] as string[],
}));

vi.mock("convex/react", async () => {
  const { getFunctionName } = await import("convex/server");
  return {
    useQuery: (ref: never) => {
      server.asked.push(getFunctionName(ref));
      return server.answer;
    },
  };
});

import BuildWithAiPage from "./page";

const writeText = vi.fn();

beforeEach(() => {
  server.answer = { address: ADDRESS };
  server.asked = [];
  writeText.mockReset().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
});

afterEach(cleanup);

const section = (name: string) => within(screen.getByRole("region", { name }));
const steps = (name: string) =>
  section(name)
    .getAllByRole("listitem")
    .map((li) => li.textContent?.replace(/\s+/g, " "));

describe("the address", () => {
  it("shows what the server answered and copies exactly that", async () => {
    render(<BuildWithAiPage />);
    expect(new Set(server.asked)).toEqual(new Set(["mcpAccess:connectorAddress"]));
    const address = section("NeonBinder's address");
    expect(address.getByText(ADDRESS)).toBeTruthy();

    fireEvent.click(address.getByRole("button", { name: "Copy address" }));
    expect(await address.findByText("Address copied.")).toBeTruthy();
    expect(writeText.mock.calls).toEqual([[ADDRESS]]);
  });

  it("says what to do when the clipboard refuses", async () => {
    writeText.mockRejectedValue(new Error("denied"));
    render(<BuildWithAiPage />);
    fireEvent.click(screen.getByRole("button", { name: "Copy address" }));
    expect(await screen.findByText("Couldn't copy. Select the text and copy it by hand.")).toBeTruthy();
  });

  it("keeps the address, and only the address, out of session recordings", () => {
    const { container } = render(<BuildWithAiPage />);
    expect([...container.querySelectorAll(".ph-no-capture")].map((el) => el.textContent)).toEqual([ADDRESS]);
  });

  it.each([
    ["loading", undefined, "Loading the address…"],
    ["not set up", { address: null }, "This NeonBinder has no address for AI apps yet."],
  ])("says so while %s, with nothing to copy and the steps still there", (_state, answer, line) => {
    server.answer = answer;
    render(<BuildWithAiPage />);
    expect(section("NeonBinder's address").getByRole("status").textContent).toBe(line);
    expect(screen.queryByRole("button", { name: "Copy address" })).toBeNull();
    expect(steps("Claude")).toHaveLength(3);
    expect(steps("ChatGPT")).toHaveLength(5);
  });
});

it.each([
  ["Address to copy", ADDRESS],
  ["Prompt to copy", CHECK_PROMPT],
])("selects all of %s when the keyboard reaches it", (name, text) => {
  render(<BuildWithAiPage />);
  const pasteable = screen.getByRole("group", { name });
  expect(pasteable.tabIndex).toBe(0);
  expect(pasteable.className).toContain("focus-outline");
  window.getSelection()?.removeAllRanges();
  act(() => pasteable.focus());
  expect(window.getSelection()?.toString()).toBe(text);
});

describe("the steps", () => {
  it("walks through Claude", () => {
    render(<BuildWithAiPage />);
    expect(steps("Claude")).toEqual([
      "Open Connectors in Claude (opens in a new tab). Choose Add, then Add custom connector.",
      "Paste the address and choose Continue. Keep the settings Claude picked and choose Add.",
      "Choose Connect and sign in to NeonBinder with your own admin account. Allow both permissions: reading sets and building sets.",
    ]);
  });

  it("walks through ChatGPT", () => {
    render(<BuildWithAiPage />);
    expect(steps("ChatGPT")).toEqual([
      "On the web, open Plugins in ChatGPT (opens in a new tab). Choose Add, then Add custom MCP server.",
      "Name it NeonBinder, paste the address in Server URL and leave Authentication on OAuth.",
      "Tick I understand and want to continue, then choose Create as a plugin.",
      "Connect it and sign in to NeonBinder with your own admin account. Allow both permissions: reading sets and building sets.",
      "In a chat, type @ and pick NeonBinder. ChatGPT asks before each change unless you tell it not to.",
    ]);
  });

  it.each([
    [/^Connectors in Claude\s+\(opens in a new tab\)$/, "https://claude.ai/customize/connectors"],
    [/^Plugins in ChatGPT\s+\(opens in a new tab\)$/, "https://chatgpt.com/plugins"],
  ])("opens %s in a new tab", (name, href) => {
    render(<BuildWithAiPage />);
    const link = screen.getByRole("link", { name });
    expect(link.getAttribute("href")).toBe(href);
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toContain("noopener");
  });
});

describe("the check prompt", () => {
  it("copies the check prompt, and says what no tools means", async () => {
    render(<BuildWithAiPage />);
    const check = section("Check it worked");
    expect(check.getByText(CHECK_PROMPT)).toBeTruthy();
    fireEvent.click(check.getByRole("button", { name: "Copy prompt" }));
    await waitFor(() => expect(check.getByRole("status").textContent).toBe("Prompt copied."));
    expect(writeText.mock.calls).toEqual([[CHECK_PROMPT]]);
    expect(check.getByText(/No tools usually means the account you signed in with isn't an admin\./)).toBeTruthy();
  });

  it("ends the section by saying there is nothing to install", () => {
    render(<BuildWithAiPage />);
    expect(screen.getByRole("region", { name: "Check it worked" }).lastElementChild?.textContent).toBe(
      "There's nothing else to install. NeonBinder brings its own set-building instructions.",
    );
  });
});

it("heads the page with an h2, leaves the h1 to the section, and titles the tab", () => {
  render(<BuildWithAiPage />);
  expect(screen.queryByRole("heading", { level: 1 })).toBeNull();
  expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual(["Build sets with AI"]);
  expect(screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual([
    "NeonBinder's address",
    "Claude",
    "ChatGPT",
    "Check it worked",
  ]);
  expect(document.title).toBe("Build sets with AI · Admin");
});

describe("axe, in both modes", () => {
  it("passes with an address", async () => {
    const { container } = render(<BuildWithAiPage />);
    await expectAccessibleInBothModes(container, { label: "build sets with AI" });
  });

  it("passes with no address", async () => {
    server.answer = { address: null };
    const { container } = render(<BuildWithAiPage />);
    await expectAccessibleInBothModes(container, { label: "build sets with AI, no address" });
  });

  it("passes after the clipboard refuses", async () => {
    writeText.mockRejectedValue(new Error("denied"));
    const { container } = render(<BuildWithAiPage />);
    fireEvent.click(screen.getByRole("button", { name: "Copy address" }));
    await screen.findByText("Couldn't copy. Select the text and copy it by hand.");
    await expectAccessibleInBothModes(container, { label: "build sets with AI, copy refused" });
  });
});
