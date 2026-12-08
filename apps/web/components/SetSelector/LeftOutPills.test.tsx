/**
 * NEO-665 — the shared "Left out to fit" line: one purple pill per item, as a
 * list named by its visible label; nothing at all for an empty list.
 */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import LeftOutPills from "./LeftOutPills";
import { tagRoomForLeftOut } from "./tag-pill-title";

afterEach(cleanup);

describe("LeftOutPills", () => {
  test("one purple list item per thing left out, in a list named 'Left out to fit'", () => {
    render(<LeftOutPills items={["Cincinnati Reds", "#DD-11", "/99"]} />);
    const list = screen.getByRole("list", { name: "Left out to fit" });
    const pills = within(list).getAllByRole("listitem");
    expect(pills.map((li) => li.firstChild?.textContent)).toEqual(["Cincinnati Reds", "#DD-11", "/99"]);
    for (const pill of pills) {
      expect(pill.className).toContain("text-neon-purple-text");
      // Wraps inside itself; never an ellipsis or a clip.
      expect(pill.className).toContain("wrap-anywhere");
      expect(pill.className).not.toContain("truncate");
    }
    expect(screen.getByText("Left out to fit")).toBeTruthy();
  });

  test("the id lands on the wrapper, so a description reads the label, pills and trailing text", () => {
    render(<LeftOutPills id="line" items={["RELIC"]} trailing={<span>(2 cards)</span>} />);
    const line = document.getElementById("line");
    expect(line?.textContent).toBe("Left out to fitRELIC(2 cards)");
    expect(line?.contains(screen.getByRole("list", { name: "Left out to fit" }))).toBe(true);
  });

  test("every item but the last ends in a screen-reader-only comma, so a flattened read does not run them together", () => {
    render(<LeftOutPills id="line" items={["Cincinnati Reds", "#DD-11", "/99"]} />);
    const pills = within(screen.getByRole("list", { name: "Left out to fit" })).getAllByRole("listitem");
    expect(pills.map((li) => li.querySelector(".sr-only")?.textContent ?? null)).toEqual([", ", ", ", null]);
    expect(document.getElementById("line")?.textContent).toBe("Left out to fitCincinnati Reds, #DD-11, /99");
  });

  test("the list keeps its role under list-style: none", () => {
    const { container } = render(<LeftOutPills items={["RELIC"]} />);
    expect(container.querySelector("ul")?.getAttribute("role")).toBe("list");
  });

  test("listNamed={false}: the list carries no name, so a description that points at the wrapper keeps the pills", () => {
    render(<LeftOutPills id="line" listNamed={false} items={["Cincinnati Reds", "RELIC"]} />);
    expect(screen.queryByRole("list", { name: "Left out to fit" })).toBeNull();
    const list = screen.getByRole("list");
    expect(list.hasAttribute("aria-labelledby")).toBe(false);
    expect(within(list).getAllByRole("listitem")).toHaveLength(2);
    expect(document.getElementById("line")?.textContent).toBe("Left out to fitCincinnati Reds, RELIC");
  });

  test("renders nothing for an empty list", () => {
    const { container } = render(<LeftOutPills items={[]} />);
    expect(container.firstChild).toBeNull();
  });

  test("plain by default: no button anywhere unless a caller opts in", () => {
    render(<LeftOutPills items={["Cincinnati Reds", "RELIC"]} />);
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });

  describe("onRestore (NEO-712)", () => {
    test("each pill is a button named 'Put back <item>', inside its list item", () => {
      render(<LeftOutPills items={["Cincinnati Reds", "#DD-11", "/99"]} onRestore={() => {}} />);
      const pills = within(screen.getByRole("list", { name: "Left out to fit" })).getAllByRole("listitem");
      expect(pills.map((li) => li.querySelector("button")?.getAttribute("aria-label"))).toEqual([
        "Put back Cincinnati Reds",
        "Put back #DD-11",
        "Put back /99",
      ]);
      // The visible pill text is still just the item (the name starts with it: label in name).
      expect(pills.map((li) => li.firstChild?.textContent)).toEqual(["Cincinnati Reds", "#DD-11", "/99"]);
      expect(pills.map((li) => li.querySelector(".sr-only")?.textContent ?? null)).toEqual([", ", ", ", null]);
      for (const pill of pills) {
        expect(pill.className).toContain("text-neon-purple-text");
        expect(pill.className).toContain("wrap-anywhere");
      }
    });

    test("pressing a pill hands the item over, once, and a button has a visible focus ring", () => {
      const onRestore = vi.fn();
      render(<LeftOutPills items={["Cincinnati Reds", "RELIC"]} onRestore={onRestore} />);
      const button = screen.getByRole("button", { name: "Put back RELIC" });
      expect(button.className).toContain("focus-outline");
      fireEvent.click(button);
      expect(onRestore).toHaveBeenCalledTimes(1);
      expect(onRestore).toHaveBeenCalledWith("RELIC");
    });

    test("the wrapper text and the id still read the label, pills and trailing text", () => {
      render(<LeftOutPills id="line" items={["Cincinnati Reds", "RELIC"]} onRestore={() => {}} trailing={<span>(2 cards)</span>} />);
      expect(document.getElementById("line")?.textContent).toBe("Left out to fitCincinnati Reds, RELIC(2 cards)");
    });
  });
});

describe("LeftOutPills with room (NEO-743)", () => {
  test("every item fits under the cap: the line says it is not in the stored title, and the pills offer to put them back", () => {
    const onRestore = vi.fn();
    render(<LeftOutPills items={["HC", "SER2"]} room={20} onRestore={onRestore} />);
    expect(screen.getByText("Not in the stored title.")).toBeTruthy();
    expect(screen.queryByText("Left out to fit")).toBeNull();
    const list = screen.getByRole("list", { name: "Not in the stored title." });
    const buttons = within(list).getAllByRole("button");
    expect(buttons.map((b) => b.textContent)).toEqual(["Put back HC", "Put back SER2"]);
    expect(buttons.map((b) => b.getAttribute("aria-label"))).toEqual(["Put back HC", "Put back SER2"]);
    fireEvent.click(buttons[1]);
    expect(onRestore).toHaveBeenCalledWith("SER2");
  });

  test("an item that would not fit keeps today's wording", () => {
    render(<LeftOutPills items={["HC", "SER2"]} room={4} onRestore={vi.fn()} />);
    expect(screen.getByText("Left out to fit")).toBeTruthy();
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["HC", "SER2"]);
  });

  test("without room it is as it was", () => {
    render(<LeftOutPills items={["HC"]} />);
    expect(screen.getByText("Left out to fit")).toBeTruthy();
  });
});

describe("tagRoomForLeftOut", () => {
  test("room only when every pill is a card tag no code chip owns", () => {
    expect(tagRoomForLeftOut(["BKS"], ["RC", "bks"], 60, 80)).toBe(20);
    expect(tagRoomForLeftOut(["BKS", "Cincinnati Reds"], ["BKS"], 60, 80)).toBeUndefined();
    expect(tagRoomForLeftOut(["RC"], ["RC"], 60, 80)).toBeUndefined();
    expect(tagRoomForLeftOut([], ["BKS"], 60, 80)).toBeUndefined();
    expect(tagRoomForLeftOut(["BKS"], undefined, 60, 80)).toBeUndefined();
  });
});
