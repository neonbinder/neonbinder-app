/**
 * NEO-500 — the Pick List in the public demo: reachable logged out, rows that
 * mark pulled with Undo, sort on the URL by replace, By the Box as Back steps.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from "react-router";
import { Theme } from "@radix-ui/themes";
import PublicCollectionDemo from "../PublicCollectionDemo";
import { PICK_DENSITY_KEY, resetPickDensityForTests } from "@/src/hooks/usePickDensity";

vi.mock("@clerk/clerk-react", () => ({ useAuth: () => ({ isLoaded: true, isSignedIn: false }) }));
vi.mock("convex/react", () => ({}));

const PICK_URL = "/binder-tracking?demo=on&side=inventory&tab=pick";

function LocationProbe() {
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

function renderPick(url = PICK_URL) {
  render(
    <Theme>
      <MemoryRouter initialEntries={["/binder-tracking?demo=on", url]} initialIndex={1}>
        <Routes>
          <Route
            path="/binder-tracking"
            element={
              <>
                <PublicCollectionDemo onExit={vi.fn()} keepParams={{ demo: "on" }} />
                <LocationProbe />
              </>
            }
          />
        </Routes>
      </MemoryRouter>
    </Theme>,
  );
}

// NEO-616: FinalCollectionPage loads the Pick List with React.lazy, so the first
// test to open the tab paid the cold dynamic import (a ~2000-line module and its
// graph) inside findByRole's 1 s window, and a loaded full run lost that race.
// Load the modules once here (a hook has its own 60 s budget, not a test's 1 s
// wait or 5 s test) and every test finds them already resolved.
beforeAll(async () => {
  await import("./PickListTab");
  await import("./convexPickStore");
}, 60_000);

const pageUrl = () => new URLSearchParams(screen.getByRole("status", { name: "Page URL" }).textContent!.split("?")[1]);
const toggle = (name: RegExp) => screen.getByRole("button", { name });

afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
  // NEO-522: the row size is this device's; each test starts Spacious.
  window.localStorage.clear();
  resetPickDensityForTests();
});

describe("the Pick List demo", () => {
  it("opens logged out on the inventory side, Can't find it first, then the sets behind their sport", async () => {
    renderPick();
    expect(await screen.findByRole("heading", { level: 2, name: "Pick List" })).toBeTruthy();
    const table = screen.getByRole("table", { name: "Cards to pull" });
    const groups = within(table)
      .getAllByRole("rowheader")
      .map((h) => h.textContent);
    expect(groups[0]).toContain("Can't find it");
    expect(groups[1]).toContain("Baseball");
    expect(groups[1]).toContain("2026 Topps Series 1");
    expect(groups.at(-1)).toContain("Sold since you started");
    // Heading navigation reaches every group.
    expect(within(table).getByRole("heading", { level: 3, name: "Can't find it" })).toBeTruthy();
    expect(within(table).getByRole("heading", { level: 3, name: "2026 Topps Series 1" })).toBeTruthy();
  });

  it("files a sale NB couldn't match with its set when the listing says what it is, marked Not in NB (NEO-509)", async () => {
    renderPick();
    // The toggle reads the title's parts as pauses: "2024 Score #302 · Malik Nabers" visibly.
    const nabers = await screen.findByRole("button", { name: "Pulled 2024 Score #302, Malik Nabers, not in Neon Binder, BSC 88240" });
    const row = nabers.closest("tr")!;
    expect(within(row).getAllByText("Not in Neon Binder", { exact: true }).length).toBeGreaterThan(0);
    // The chip says why, to a pointer and to a screen reader (the demo has no Sales tab to link to).
    const chip = within(row).getAllByText("Not in Neon Binder", { exact: true })[0].parentElement!;
    expect(chip.getAttribute("title")).toBe("No copy here. Go by the listing.");
    expect(chip.textContent).toBe("Not in Neon Binder. No copy here. Go by the listing.");
    expect(within(row).queryByText("Unmatched")).toBeNull();
    expect(within(row).getAllByText("#302").length).toBeGreaterThan(0);
    // The listing said Base, so the Base tag. NEO-522: no note under it; the chip already says where to look.
    expect(within(row).getAllByText("Base", { exact: true }).length).toBeGreaterThan(0);
    expect(within(row).queryByText("Neon Binder couldn't match this line. Check the sales platform.")).toBeNull();
    // Under the 2024 Score divider, before that set's insert, not in Can't find it.
    const group = row.closest("tbody")!;
    expect(within(group).getByRole("heading", { level: 3, name: "2024 Score" })).toBeTruthy();
    const order = within(group)
      .getAllByRole("button", { name: /^Pulled / })
      .map((b) => b.getAttribute("aria-label"));
    expect(order[0]).toBe(nabers.getAttribute("aria-label"));
    expect(order[1]).toMatch(/^Pulled #7 JC Latham/);
    fireEvent.click(nabers);
    expect(nabers.getAttribute("aria-pressed")).toBe("true");
  });

  it("never gives two rows' controls the same name", async () => {
    renderPick();
    const names = (await screen.findAllByRole("button", { name: /^Pulled / })).map((b) => b.getAttribute("aria-label"));
    expect(new Set(names).size).toBe(names.length);
    fireEvent.click(screen.getByRole("button", { name: "Group by order" }));
    const grouped = screen.getAllByRole("button", { name: /^Pulled / }).map((b) => b.getAttribute("aria-label"));
    expect(new Set(grouped).size).toBe(grouped.length);
  });

  it("marks a row pulled with a tap and takes it back with Undo", async () => {
    renderPick();
    const trout = await screen.findByRole("button", { name: /^Pulled #27 Mike Trout/ });
    expect(trout.getAttribute("aria-pressed")).toBe("false");
    // A click on the name's cell (the wide screen's Player column) pulls the row.
    const name = within(trout.closest("tr")!)
      .getAllByText("Mike Trout")
      .find((el) => !el.closest("button"))!;
    fireEvent.click(name);
    expect(trout.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText("Pulled #27 Mike Trout.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(toggle(/^Pulled #27 Mike Trout/).getAttribute("aria-pressed")).toBe("false");
  });

  it("moves between rows with the arrow keys", async () => {
    renderPick();
    const toggles = (await screen.findAllByRole("button", { name: /^Pulled / })).filter((b) => b.closest("tbody"));
    act(() => toggles[0].focus());
    fireEvent.keyDown(toggles[0], { key: "ArrowDown" });
    expect(document.activeElement).toBe(toggles[1]);
    fireEvent.keyDown(toggles[1], { key: "End" });
    expect(document.activeElement).toBe(toggles.at(-1));
  });

  it("sorts on the URL in place and Back to default clears it", async () => {
    renderPick();
    fireEvent.click(await screen.findByRole("button", { name: /^Player/ }));
    expect(pageUrl().get("psort")).toBe("player");
    fireEvent.click(screen.getByRole("button", { name: "Only slabs" }));
    expect(pageUrl().get("pslabs")).toBe("1");
    expect(screen.getAllByRole("button", { name: /^Pulled / })).toHaveLength(2);
    expect(screen.getByText("2 match.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Back to default" }));
    // The button switches itself off, so the keyboard lands on Find, not the page.
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Find a card" }));
    expect(pageUrl().get("psort")).toBeNull();
    expect(pageUrl().get("pslabs")).toBeNull();
    // Sorting and filtering replaced the entry: Back leaves the Pick List.
    fireEvent.click(screen.getByRole("button", { name: "Browser Back" }));
    expect(pageUrl().get("tab")).toBeNull();
  });

  it("walks By the Box one box at a time, each Next a Back step", async () => {
    renderPick();
    fireEvent.click(await screen.findByRole("link", { name: "By the Box" }));
    expect(screen.getByRole("heading", { level: 3 }).textContent).toBe("Box 1 of 5 · 2026 Baseball · 6 to pull");
    const slots = within(screen.getByRole("table")).getAllByRole("button", { name: /^Pulled / });
    expect(slots[0].getAttribute("aria-label")).toMatch(/^Pulled #27 Mike Trout/);
    fireEvent.click(screen.getByRole("button", { name: "Next box" }));
    expect(screen.getByRole("heading", { level: 3 }).textContent).toContain("Box 2 of 5 · Box 2");
    fireEvent.click(screen.getByRole("button", { name: "Browser Back" }));
    expect(screen.getByRole("heading", { level: 3 }).textContent).toContain("Box 1 of 5");
  });

  it("names the box in the title, says the sales NB couldn't place are coming, walks Not in a box by set, and ends on Can't find it", async () => {
    renderPick();
    fireEvent.click(await screen.findByRole("link", { name: "By the Box" }));
    expect(document.title).toContain("2026 Baseball");
    // Three: the demo's listing NB filed by its words (Not in a box) and its two strays (Can't find it).
    expect(screen.getByText("Plus 3 sales Neon Binder couldn't place. They wait after the boxes.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Print this box" })).toBeTruthy();
    for (let i = 0; i < 4; i += 1) fireEvent.click(screen.getByRole("button", { name: "Next box" }));
    fireEvent.click(screen.getByRole("button", { name: "Not in a box (1)" }));
    expect(screen.getByRole("heading", { level: 3, name: "Not in a box · 1 to pull" })).toBeTruthy();
    expect(screen.getByText("Neon Binder has no copy of these, so no box to check. Go by each listing, set by set.")).toBeTruthy();
    const described = screen.getByRole("table", { name: "Sales not in Neon Binder, by set" });
    // The list's own set divider, its sport's tab beside it.
    expect(within(described).getByRole("heading", { level: 3, name: "2024 Score" })).toBeTruthy();
    expect(within(described).getByRole("button", { name: "Pulled 2024 Score #302, Malik Nabers, not in Neon Binder, BSC 88240" })).toBeTruthy();
    expect(within(described).getAllByText("Not in Neon Binder", { exact: true }).length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "All found" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Can't find it (2)" }));
    expect(screen.getByRole("heading", { level: 3, name: "Last stop · Can't find it · 2 to pull" })).toBeTruthy();
    expect(screen.getByText("These sales don't say enough to file. Check the sales platform.")).toBeTruthy();
    const lost = screen.getByRole("table", { name: "Sales Neon Binder couldn't place" });
    expect(within(lost).getAllByRole("button", { name: /^Pulled / })).toHaveLength(2);
    // The heading already says it: no Not in NB chip here.
    expect(within(lost).queryByText("Not in Neon Binder", { exact: true })).toBeNull();
    // Back steps to Not in a box.
    fireEvent.click(screen.getByRole("button", { name: "Browser Back" }));
    expect(screen.getByRole("heading", { level: 3, name: "Not in a box · 1 to pull" })).toBeTruthy();
  });

  it("Only not in NB keeps just the sales NB has no card for, and Back to default clears it", async () => {
    renderPick();
    fireEvent.click(await screen.findByRole("button", { name: "Only not in Neon Binder" }));
    expect(pageUrl().get("pnotnb")).toBe("1");
    expect(screen.getByRole("button", { name: "Only not in Neon Binder" }).getAttribute("aria-pressed")).toBe("true");
    const names = screen.getAllByRole("button", { name: /^Pulled / }).map((b) => b.getAttribute("aria-label"));
    expect(names).toHaveLength(3);
    expect(names.every((n) => !n!.startsWith("Pulled #"))).toBe(true);
    expect(screen.getByText("3 match.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Back to default" }));
    expect(pageUrl().get("pnotnb")).toBeNull();
  });

  it("Box done marks the box after a confirm and steps to the next one", async () => {
    renderPick();
    fireEvent.click(await screen.findByRole("link", { name: "By the Box" }));
    const done = screen.getByRole("button", { name: "Box done" });
    fireEvent.click(done);
    expect(done.textContent).toBe("Pull all 6 here?");
    fireEvent.click(done);
    expect(screen.getByRole("heading", { level: 3 }).textContent).toContain("Box 2 of 5");
    fireEvent.click(screen.getByRole("button", { name: "Previous box" }));
    expect(screen.getByRole("heading", { level: 3 }).textContent).toBe("Box 1 of 5 · 2026 Baseball · all pulled");
  });

  it("Pull Complete asks first, then marks everything left and keeps the keyboard", async () => {
    renderPick();
    const pull = await screen.findByRole("button", { name: "Pull Complete" });
    fireEvent.click(pull);
    expect(pull.textContent).toMatch(/^Pull all \d+\?$/);
    // Not yet backs out.
    fireEvent.click(screen.getByRole("button", { name: "Not yet" }));
    expect(pull.textContent).toBe("Pull Complete");
    expect(screen.getAllByRole("button", { name: /^Pulled / }).some((b) => b.getAttribute("aria-pressed") === "false")).toBe(true);
    fireEvent.click(pull);
    act(() => pull.focus());
    fireEvent.click(pull);
    expect(screen.getByText("All pulled! Totally tubular.")).toBeTruthy();
    // NEO-520: the totals never call a line a card; a line NB didn't list may be anything.
    expect(screen.getByText("Everything on the list is pulled. Hit Undo to put the last one back.")).toBeTruthy();
    expect(screen.getByText(/^Pulled the last \d+\. Pull complete!$/)).toBeTruthy();
    const count = screen.getByText((_, el) => el?.tagName === "P" && /^\d+ of \d+ pulled$/.test(el.textContent ?? ""));
    expect(count.textContent).not.toMatch(/card/i);
    expect(screen.getAllByRole("button", { name: /^Pulled / }).every((b) => b.getAttribute("aria-pressed") === "true")).toBe(true);
    expect(pull.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(pull);
  });

  it("with a filter on, pulls only the rows that match", async () => {
    renderPick();
    fireEvent.click(await screen.findByRole("button", { name: "Only slabs" }));
    const pull = screen.getByRole("button", { name: "Pull these 2" });
    fireEvent.click(pull);
    expect(pull.textContent).toBe("Pull these 2?");
    fireEvent.click(pull);
    expect(screen.getAllByRole("button", { name: /^Pulled / }).every((b) => b.getAttribute("aria-pressed") === "true")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Back to default" }));
    const all = screen.getAllByRole("button", { name: /^Pulled / });
    expect(all.filter((b) => b.getAttribute("aria-pressed") === "true")).toHaveLength(2);
  });

  it("prints a dense sheet, one line per card, only while printing", async () => {
    renderPick();
    await screen.findByRole("table", { name: "Cards to pull" });
    expect(screen.queryByRole("table", { name: "Pick sheet" })).toBeNull();
    act(() => {
      window.dispatchEvent(new Event("beforeprint"));
    });
    const sheet = screen.getByRole("table", { name: "Pick sheet" });
    const lines = within(sheet).getAllByRole("row").filter((r) => r.closest("tbody") && !within(r).queryByRole("rowheader"));
    // One line per row on screen: 29 sales, the two-order Skenes merged into one.
    expect(lines).toHaveLength(screen.getAllByRole("button", { name: /^Pulled / }).length);
    const groups = within(sheet).getAllByRole("rowheader").map((h) => h.textContent);
    // The sport is written once, where it starts.
    expect(groups.filter((g) => g?.startsWith("Baseball"))).toHaveLength(1);
    expect(groups.some((g) => g?.startsWith("2022 Topps Heritage"))).toBe(true);
    expect(within(sheet).getAllByText(/Last ones/).length).toBeGreaterThan(0);
    // The described sale prints like a card, marked Not in NB, its next step kept and free to wrap.
    const nabers = lines.find((r) => r.textContent?.includes("Malik Nabers"))!;
    expect(nabers.textContent).toContain("#302");
    expect(nabers.textContent).toContain("Not in Neon Binder");
    expect(nabers.textContent).toContain("Base Neon Binder couldn't match this line. Check the sales platform.");
    expect(nabers.className).toContain("nb-pick-sheet-lost");
    act(() => {
      window.dispatchEvent(new Event("afterprint"));
    });
    expect(screen.queryByRole("table", { name: "Pick sheet" })).toBeNull();
  });

  it("tucks the extra filters under More filters with a count of what is on", async () => {
    renderPick();
    const more = await screen.findByRole("button", { name: "More filters" });
    expect(more.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(more);
    expect(more.getAttribute("aria-expanded")).toBe("true");
    fireEvent.change(screen.getByRole("combobox", { name: "Sport" }), { target: { value: screen.getByRole("option", { name: "Hockey" }).getAttribute("value") } });
    expect(screen.getByRole("button", { name: "More filters (1 on)" })).toBeTruthy();
  });
});

describe("NEO-522: a row read from across the room", () => {
  /** The row's own words, outside the card picture (whose face prints the team). */
  const rowWords = (row: HTMLElement) =>
    [...row.querySelectorAll("td")]
      .filter((td) => !td.querySelector(".nb-pick-thumb"))
      .map((td) => td.textContent)
      .join(" ");
  const rowOf = async (name: RegExp) => (await screen.findByRole("button", { name })).closest("tr")!;

  it("drops the team line: the card's picture carries it", async () => {
    renderPick();
    const trout = await rowOf(/^Pulled #27 Mike Trout/);
    expect(within(trout).getAllByText("Mike Trout").length).toBeGreaterThan(0);
    expect(rowWords(trout)).not.toContain("Angels");
  });

  it("tags each row with its variant's own name in its divider's colour, the kind read out first", async () => {
    renderPick();
    const tagOf = (row: HTMLElement, text: string) => within(row).getAllByText(text, { exact: true })[0].parentElement!;

    const trout = await rowOf(/^Pulled #27 Mike Trout/);
    const base = tagOf(trout, "Base");
    expect(base.textContent).toBe("Base");
    expect(base.getAttribute("title")).toBe("Base");
    expect(base.className).toContain("bg-variant-base");

    const ohtani = await rowOf(/^Pulled #8B-7 Shohei Ohtani/);
    const insert = tagOf(ohtani, "8 Bit Ballers");
    expect(insert.textContent).toBe("Insert: 8 Bit Ballers");
    expect(insert.getAttribute("title")).toBe("Insert: 8 Bit Ballers");
    expect(insert.className).toContain("bg-variant-insert");
    // The generic word is gone from the row: the name replaces it.
    expect(within(ohtani).queryByText("Insert", { exact: true })).toBeNull();

    const schlittler = await rowOf(/^Pulled #111 Cam Schlittler/);
    expect(tagOf(schlittler, "Gold Foil").textContent).toBe("Parallel: Gold Foil");
    const judge = await rowOf(/^Pulled #8B-12 Aaron Judge/);
    expect(tagOf(judge, "8 Bit Ballers Red").textContent).toBe("Insert parallel: 8 Bit Ballers Red");
    // A long name wraps onto more lines, never pushing the row wider and never cut short.
    const red = tagOf(judge, "8 Bit Ballers Red");
    expect(red.className).toMatch(/\bmax-w-/);
    expect(red.innerHTML).not.toMatch(/line-clamp|truncate|text-ellipsis/);
    // The serial stays with the copy's details, not the tag.
    expect(within(schlittler).getAllByText("1187/2026").length).toBeGreaterThan(0);
  });

  it("puts the tags on the name's line, never a line of their own", async () => {
    renderPick();
    const judge = await rowOf(/^Pulled #8B-12 Aaron Judge/);
    const lastOnes = within(judge).getAllByText("Last ones", { exact: true })[0];
    const name = within(judge)
      .getAllByText("Aaron Judge", { exact: true })
      .find((el) => !el.closest("button"))!;
    // One line: the name and the tags share a parent.
    expect(lastOnes.closest("span.flex-wrap")!.parentElement).toBe(name.parentElement);
  });

  it("rules a heavier line in the next variant's colour where the variant changes inside a set, a thin one elsewhere", async () => {
    renderPick();
    const cellsOf = async (name: RegExp) => [...(await rowOf(name)).querySelectorAll("td")];
    // The phone's one cell carries the rule as the columns do (it is the row's last cell).
    const ruleOf = async (name: RegExp) => (await cellsOf(name)).at(-1)!.className;
    // 2026 Topps Series 1 walks Base (#27, #150), Gold Foil, 8 Bit Ballers, 8 Bit Ballers Red.
    expect(await ruleOf(/^Pulled #27 Mike Trout/)).toContain("border-rule");
    expect(await ruleOf(/^Pulled #27 Mike Trout/)).not.toContain("border-b-[3px]");
    const skenes = await ruleOf(/^Pulled #150 Paul Skenes/);
    expect(skenes).toContain("border-b-[3px]");
    expect(skenes).toContain("border-b-variant-parallel-rule");
    expect(await ruleOf(/^Pulled #111 Cam Schlittler/)).toContain("border-b-variant-insert-rule");
    expect(await ruleOf(/^Pulled #8B-7 Shohei Ohtani/)).toContain("border-b-variant-insert-parallel-rule");
    // The set's last row: the next divider's own rule takes over.
    expect(await ruleOf(/^Pulled #8B-12 Aaron Judge/)).not.toContain("border-b-[3px]");
    // A sub-divider: it starts at the Variant column; the tick and the picture keep the thin line.
    const cells = await cellsOf(/^Pulled #150 Paul Skenes/);
    const from = cells.findIndex((td) => td.querySelector("[title]"));
    expect(from).toBeGreaterThan(1);
    for (const td of cells.slice(0, from)) {
      expect(td.className).toContain("border-rule");
      expect(td.className).not.toContain("border-b-[3px]");
    }
    expect(cells.slice(from).every((td) => td.className.includes("border-b-variant-parallel-rule"))).toBe(true);
  });

  it("rules a set's break heavier than a variant's", async () => {
    renderPick();
    const head = (await screen.findByRole("rowheader", { name: /^Baseball 2026 Topps Series 1/ })) as HTMLElement;
    expect(head.className).toContain("border-b-[5px]");
  });

  it("reads a numbered copy's serial and the markers at the row's scale", async () => {
    renderPick();
    const schlittler = await rowOf(/^Pulled #111 Cam Schlittler/);
    // The row's own serial, not the one the card picture prints.
    const serial = within(schlittler)
      .getAllByText("1187/2026")
      .find((el) => !el.closest(".nb-pick-thumb"))!;
    expect(serial.className).toContain("text-base");
    expect(serial.className).toContain("font-bold");
    expect(serial.className).toContain("@min-[62rem]:text-xl");
    const judge = await rowOf(/^Pulled #8B-12 Aaron Judge/);
    const lastOnes = within(judge).getAllByText("Last ones", { exact: true })[0];
    expect(lastOnes.className).toContain("text-base");
    expect(lastOnes.className).toContain("font-bold");
  });

  it("files Can't find it's reason under the listing's words, leaving the Set column to the sport", async () => {
    renderPick();
    const witt = await rowOf(/^Pulled 2026 Topps Heritage Clubhouse Collection Relic Bobby Witt Jr\./);
    const why = "Neon Binder has no 2026 Topps Heritage checklist yet.";
    const wide = [...witt.querySelectorAll("td")].find((td) => td.getAttribute("colspan") === "3")!;
    expect(within(wide).getByText(why)).toBeTruthy();
    expect(wide.textContent).toContain("Bobby Witt Jr.");
    expect(wide.nextElementSibling!.textContent).not.toContain(why);
  });

  it("hides the Set and Serial sorts' dot until they sit side by side", async () => {
    renderPick();
    const table = await screen.findByRole("table", { name: "Cards to pull" });
    const dot = within(table).getByRole("button", { name: "Serial" }).previousElementSibling!;
    expect(dot.textContent?.trim()).toBe("·");
    expect(dot.className).toContain("hidden");
    expect(dot.className).toContain("@min-[62rem]:inline");
  });

  it("draws no variant rule under Can't find it, nor at a box's stop", async () => {
    renderPick();
    const thick = (scope: HTMLElement) => [...scope.querySelectorAll("td")].filter((td) => td.className.includes("border-b-[3px]"));
    const witt = await rowOf(/^Pulled 2026 Topps Heritage Clubhouse Collection Relic Bobby Witt Jr\./);
    const cantFind = witt.closest("tbody")!;
    expect(within(cantFind).getAllByRole("button", { name: /^Pulled / }).length).toBeGreaterThan(1);
    expect(thick(cantFind)).toHaveLength(0);
    cleanup();
    // By the Box: each box is one run in slot order, whatever variants sit in it.
    renderPick(`${PICK_URL}&pv=box`);
    const box = await screen.findByRole("table", { name: /^Cards to pull from / });
    const roles = new Set(
      [...box.querySelectorAll(".nb-pick-band")].map((el) => [...el.classList].find((c) => c.startsWith("bg-variant-"))).filter(Boolean),
    );
    // The stop mixes variants, so a rule would show if a box drew one.
    expect(roles.size).toBeGreaterThan(1);
    expect(thick(box)).toHaveLength(0);
    cleanup();
    renderPick(`${PICK_URL}&pv=box&pbox=cant-find`);
    expect(thick(await screen.findByRole("table", { name: "Sales Neon Binder couldn't place" }))).toHaveLength(0);
  });

  it("hides a phone row's variant span when it holds nothing, so no stray gap sits before the number", async () => {
    window.localStorage.setItem(PICK_DENSITY_KEY, "condensed");
    resetPickDensityForTests();
    renderPick();
    const trout = await rowOf(/^Pulled #27 Mike Trout/);
    const phone =[...trout.querySelectorAll("td")].find((td) => td.classList.contains("md:hidden"))!;
    // The flex row's first-level spans: quantity, variant, number, player. The variant's is the one with the chip gap.
    const variant = [...phone.querySelectorAll("span")].filter((el) => el.className.includes("gap-1.5") && el.parentElement?.className.includes("items-baseline"));
    expect(variant).toHaveLength(1);
    expect(variant[0].className).toContain("empty:hidden");
    // The wide Variant cell stays a cell of its own, so the columns line up.
    // (NEO-753: it holds the kind as screen-reader text now, no chip.)
    expect([...trout.querySelectorAll("td")].some((td) => td.className.includes("max-md:hidden") && td.querySelector(".sr-only")?.textContent === "Base ")).toBe(true);
  });

  it("names the card's team on its picture, where the row no longer prints it", async () => {
    renderPick();
    expect(await screen.findByRole("button", { name: /^Bigger picture of #27 Mike Trout, Angels, / })).toBeTruthy();
  });

  it("draws no variant rule in a flat run sorted by a column", async () => {
    renderPick(`${PICK_URL}&psort=player`);
    const cells = [...(await rowOf(/^Pulled #150 Paul Skenes/)).querySelectorAll("td")];
    expect(cells.some((td) => td.className.includes("border-b-[3px]"))).toBe(false);
  });

  it("keeps the box the size of the text, the button around it the target", async () => {
    renderPick();
    const toggle = await screen.findByRole("button", { name: /^Pulled #27 Mike Trout/ });
    // A finger's 44px target at any width, 32px only for a mouse; the box inside stays 20px.
    expect(toggle.className).toContain("size-11");
    expect(toggle.className).toContain("md:pointer-fine:size-8");
    expect(toggle.className).not.toMatch(/(^|\s)md:size-8/);
    const box = toggle.querySelector("span[aria-hidden='true']")!;
    expect(box.className).toContain("size-5");
  });

  it("names the Variant column and keeps Set and Serial sorting", async () => {
    renderPick();
    const table = await screen.findByRole("table", { name: "Cards to pull" });
    expect(within(table).getByRole("columnheader", { name: "Variant" })).toBeTruthy();
    fireEvent.click(within(table).getByRole("button", { name: "Serial" }));
    expect(pageUrl().get("psort")).toBe("detail");
    fireEvent.click(within(table).getByRole("button", { name: "Set" }));
    expect(pageUrl().get("psort")).toBe("set");
  });

  it("drops the couldn't-match note from a sale filed with its set, and keeps Can't find it's reason", async () => {
    renderPick();
    await screen.findByRole("table", { name: "Cards to pull" });
    expect(screen.queryByText("Neon Binder couldn't match this line. Check the sales platform.")).toBeNull();
    const witt = await rowOf(/^Pulled 2026 Topps Heritage Clubhouse Collection Relic Bobby Witt Jr\./);
    expect(within(witt).getAllByText("Neon Binder has no 2026 Topps Heritage checklist yet.").length).toBeGreaterThan(0);
  });
});

describe("NEO-522: Spacious or Condensed rows", () => {
  const rowOf = async (name: RegExp) => (await screen.findByRole("button", { name })).closest("tr")!;
  const rows = () => screen.getByRole("radiogroup", { name: "Row size" });
  const option = (name: "Spacious" | "Condensed") => within(rows()).getByRole("radio", { name });
  /** The row's own words, outside the card picture (whose face prints the team). */
  const rowWords = (row: HTMLElement) =>
    [...row.querySelectorAll("td")]
      .filter((td) => !td.querySelector(".nb-pick-thumb"))
      .map((td) => td.textContent)
      .join(" ");

  it("opens Spacious; Condensed brings back the old rows: the team line, the variant name (the kind as screen-reader text) in the Variant column, the Not in Neon Binder chip in the Set column", async () => {
    renderPick();
    const table = await screen.findByRole("table", { name: "Cards to pull" });
    expect(option("Spacious").getAttribute("aria-checked")).toBe("true");
    expect(option("Condensed").getAttribute("aria-checked")).toBe("false");
    expect(table.className).toContain("nb-pick-spacious");

    fireEvent.click(option("Condensed"));
    expect(option("Condensed").getAttribute("aria-checked")).toBe("true");
    expect(option("Spacious").getAttribute("aria-checked")).toBe("false");
    expect(window.localStorage.getItem(PICK_DENSITY_KEY)).toBe("condensed");
    expect(table.className).not.toContain("nb-pick-spacious");
    // A Variant column leads the number, as Spacious's does (the variant is the order a picker reads).
    expect(within(table).getByRole("columnheader", { name: "Variant" })).toBeTruthy();
    expect(within(table).getByRole("button", { name: "Serial" })).toBeTruthy();

    // The team line under the name.
    const trout = await rowOf(/^Pulled #27 Mike Trout/);
    expect(rowWords(trout)).toContain("Angels");
    expect(within(trout).getAllByText("Angels").some((el) => el.className.includes("text-xs"))).toBe(true);
    // NEO-753: no kind chip on a Condensed row (the coloured rule and the left stripe carry the kind);
    // a screen reader still hears the word, then the variant's name as plain text beside it.
    const ohtani = await rowOf(/^Pulled #8B-7 Shohei Ohtani/);
    expect(ohtani.querySelectorAll("td .nb-pick-band.nb-pick-chip")).toHaveLength(0);
    const kind = within(ohtani).getAllByText("Insert", { exact: true })[0];
    expect(kind.className).toBe("sr-only");
    const name = within(ohtani).getAllByText("8 Bit Ballers", { exact: true })[0];
    expect(name.className).toContain("text-ink-2");
    expect(name.className).not.toContain("border");
    expect(kind.nextElementSibling).toBe(name);
    const schlittler = await rowOf(/^Pulled #111 Cam Schlittler/);
    expect(within(schlittler).getAllByText("Parallel", { exact: true }).every((el) => el.className === "sr-only")).toBe(true);
    // A sale filed with its set wears the chip under its variant, and no note repeats it.
    const nabers = await rowOf(/^Pulled 2024 Score #302, Malik Nabers/);
    expect(within(nabers).getAllByText("Not in Neon Binder", { exact: true }).length).toBeGreaterThan(0);
    expect(within(nabers).queryByText("Neon Binder couldn't match this line. Check the sales platform.")).toBeNull();
    // The bordered button is the box, 24px on every screen (NEO-598), with a larger invisible hit area.
    const tick = within(trout).getByRole("button", { name: /^Pulled #27 Mike Trout/ });
    expect(tick.className).toContain("size-6");
    expect(tick.className).not.toMatch(/size-(8|11)/);
    expect(tick.className).toContain("after:absolute");
    expect(tick.className).toContain("border-2");
  });

  it("is remembered on this device and read back on the next visit", async () => {
    renderPick();
    fireEvent.click(within(await screen.findByRole("radiogroup", { name: "Row size" })).getByRole("radio", { name: "Condensed" }));
    cleanup();
    resetPickDensityForTests();
    renderPick();
    expect((await screen.findByRole("radiogroup", { name: "Row size" })).querySelector("[aria-checked='true']")?.textContent).toBe("Condensed");
    expect(rowWords(await rowOf(/^Pulled #27 Mike Trout/))).toContain("Angels");
  });

  it("opens Spacious when this browser's storage throws", async () => {
    const get = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("SecurityError");
    });
    try {
      renderPick();
      await screen.findByRole("table", { name: "Cards to pull" });
      expect(option("Spacious").getAttribute("aria-checked")).toBe("true");
      expect(rowWords(await rowOf(/^Pulled #27 Mike Trout/))).not.toContain("Angels");
    } finally {
      get.mockRestore();
    }
  });

  it("Back to default resets the list, never the row size", async () => {
    renderPick();
    await screen.findByRole("table", { name: "Cards to pull" });
    fireEvent.click(option("Condensed"));
    fireEvent.click(screen.getByRole("button", { name: "Only slabs" }));
    fireEvent.click(screen.getByRole("button", { name: "Back to default" }));
    expect(pageUrl().get("pslabs")).toBeNull();
    expect(option("Condensed").getAttribute("aria-checked")).toBe("true");
    // Nor does the row size ride on the URL.
    expect([...pageUrl().keys()].some((k) => /dens|rows/i.test(k))).toBe(false);
  });

  it("keeps the demo's page at the wide column in both row sizes (NEO-598)", async () => {
    renderPick();
    const table = await screen.findByRole("table", { name: "Cards to pull" });
    const frame = () => table.closest<HTMLElement>("[class*='max-w-[1600px]'], [class*='max-w-6xl']")!;
    expect(frame().className).toContain("max-w-[1600px]");
    fireEvent.click(option("Condensed"));
    expect(frame().className).toContain("max-w-[1600px]");
    fireEvent.click(option("Spacious"));
    expect(frame().className).toContain("max-w-[1600px]");
  });

  it("draws a wide Condensed row for one line, sized to its content and never clipped: dense cells, the team after the name, atomic pieces nowrap (NEO-598)", async () => {
    renderPick();
    const table = await screen.findByRole("table", { name: "Cards to pull" });
    fireEvent.click(option("Condensed"));
    // Columns size to their content (auto layout), and nothing clips: no ellipsis, no hidden overflow.
    expect(table.className).not.toContain("table-fixed");
    // (The picture's cell is the card art's own markup, which clips its tiny type by design.)
    const words = [...table.querySelectorAll("td:not(.nb-pick-pic)")].map((td) => td.innerHTML).join("");
    expect(words).not.toMatch(/truncate|text-ellipsis|overflow-hidden|line-clamp/);
    const trout = await rowOf(/^Pulled #27 Mike Trout/);
    const cells = [...trout.querySelectorAll("td")];
    // Dense cells: the 24px controls set the row's height, and the cells add only py-0.5.
    expect(cells[0].className).toContain("md:py-0.5");
    expect(cells[2].className).toContain("md:py-0.5");
    // The picture: one text line tall, 5:7, on a phone too, with a larger invisible hit area.
    const thumb = within(trout).getByRole("button", { name: /^Bigger picture of #27 Mike Trout/ });
    expect(thumb.className).toContain("w-[1.07rem]");
    expect(thumb.className).not.toContain("w-8");
    expect(thumb.className).toContain("after:absolute");
    // The team sits right after the name, in the same flex-wrap line, and never breaks inside.
    const team = within(trout).getAllByText("Angels").find((el) => el.className.includes("whitespace-nowrap") && el.className.includes("text-xs"))!;
    expect(team.previousElementSibling?.textContent).toBe("Mike Trout");
    expect(team.parentElement?.className).toContain("flex-wrap");
    // The card number never breaks.
    expect(cells.some((td) => td.className.includes("whitespace-nowrap") && td.textContent === "#27")).toBe(true);
    // The wide columns that hold a number, a condition and an order shrink to their content.
    const heads = [...table.querySelectorAll("thead th")].filter((th) => th.className.includes("md:w-1"));
    expect(heads.map((th) => th.textContent?.replace(/\s+/g, " ").trim()).sort()).toEqual(expect.arrayContaining(["Condition", "No.", "Order"]));
  });

  it("rules the same heavier variant line on Condensed rows, from the Variant column on, a thin one elsewhere", async () => {
    renderPick();
    await screen.findByRole("table", { name: "Cards to pull" });
    fireEvent.click(option("Condensed"));
    const cellsOf = async (name: RegExp) => [...(await rowOf(name)).querySelectorAll("td")];
    const ruleOf = async (name: RegExp) => (await cellsOf(name)).at(-1)!.className;
    // Same walk as Spacious: Base (#27, #150), Gold Foil, 8 Bit Ballers, 8 Bit Ballers Red.
    expect(await ruleOf(/^Pulled #27 Mike Trout/)).toContain("border-rule");
    expect(await ruleOf(/^Pulled #27 Mike Trout/)).not.toContain("border-b-[3px]");
    const skenes = await ruleOf(/^Pulled #150 Paul Skenes/);
    expect(skenes).toContain("border-b-[3px]");
    expect(skenes).toContain("border-b-variant-parallel-rule");
    expect(await ruleOf(/^Pulled #111 Cam Schlittler/)).toContain("border-b-variant-insert-rule");
    expect(await ruleOf(/^Pulled #8B-7 Shohei Ohtani/)).toContain("border-b-variant-insert-parallel-rule");
    // The set's last row: the next divider's own rule takes over.
    expect(await ruleOf(/^Pulled #8B-12 Aaron Judge/)).not.toContain("border-b-[3px]");
    // Starts at the Variant column, which leads the No.: the tick and picture (and slot, qty) keep the thin line.
    const cells = await cellsOf(/^Pulled #150 Paul Skenes/);
    const from = cells.findIndex((td) => td.textContent === "#150") - 1;
    expect(from).toBeGreaterThan(1);
    expect(cells[from].textContent).toContain("Base");
    for (const td of cells.slice(0, from)) {
      expect(td.className).toContain("border-rule");
      expect(td.className).not.toContain("border-b-[3px]");
    }
    expect(cells.slice(from).every((td) => td.className.includes("border-b-variant-parallel-rule"))).toBe(true);
    // Dense padding unchanged.
    expect(cells[from].className).toContain("md:py-0.5");
  });

  it("draws no variant chip on a Condensed row: the kind is screen-reader text in the Variant cell and the phone's lead, then the name as plain text (NEO-753)", async () => {
    renderPick();
    await screen.findByRole("table", { name: "Cards to pull" });
    fireEvent.click(option("Condensed"));
    const ROLE_ROWS: [RegExp, string, string | null][] = [
      [/^Pulled #27 Mike Trout/, "Base", null],
      [/^Pulled #111 Cam Schlittler/, "Parallel", "Gold Foil"],
      [/^Pulled #8B-7 Shohei Ohtani/, "Insert", "8 Bit Ballers"],
      [/^Pulled #8B-12 Aaron Judge/, "Insert parallel", "8 Bit Ballers Red"],
    ];
    for (const [match, kind, name] of ROLE_ROWS) {
      const row = await rowOf(match);
      // No chip in the Variant cells: the kind chip's border and fill are gone from every cell's variant span.
      expect(row.querySelectorAll(".nb-pick-band.nb-pick-chip")).toHaveLength(0);
      const wide = [...row.querySelectorAll("td")].find((td) => td.nextElementSibling?.textContent?.startsWith("#") && td.className.includes("max-md:hidden"))!;
      const phone = [...row.querySelectorAll("td")].find((td) => td.className.includes("md:hidden") && !td.className.includes("max-md:hidden"))!;
      for (const cell of [wide, phone]) {
        const words = [...cell.querySelectorAll(".sr-only")].filter((el) => el.textContent === `${kind} `);
        expect(words, `${kind} in ${cell.className}`).toHaveLength(1);
        if (name) expect(words[0].nextElementSibling?.textContent).toBe(name);
      }
      // Wide: the cell reads "Parallel Gold Foil" once the screen-reader word and the name are joined.
      expect(wide.textContent?.trim()).toBe(name ? `${kind} ${name}` : kind);
    }
  });

  it("keeps a listing's own variant word, plain beside the name, with no chip and no kind (NEO-753)", async () => {
    const { DemoPickListProvider, DEMO_PICK_DATA } = await import("./demoPickStore");
    const { default: PickListTab } = await import("./PickListTab");
    const { CollectionModeProvider } = await import("../mode");
    const base = DEMO_PICK_DATA.lines.find((l) => l.listed)!;
    const word: import("./types").SaleLine = {
      ...base,
      id: "word-line",
      listingTitle: "2024 Score Variation #302 Malik Nabers",
      listed: { ...base.listed!, role: undefined, variantWord: "Variation", variantName: "Image" },
    };
    window.localStorage.setItem(PICK_DENSITY_KEY, "condensed");
    resetPickDensityForTests();
    render(
      <Theme>
        <MemoryRouter initialEntries={["/inventory?tab=pick"]}>
          <CollectionModeProvider mode="app" surface="inventory">
            <DemoPickListProvider data={{ ...DEMO_PICK_DATA, lines: [word] }}>
              <PickListTab />
            </DemoPickListProvider>
          </CollectionModeProvider>
        </MemoryRouter>
      </Theme>,
    );
    const row = (await screen.findByRole("button", { name: /^Pulled / })).closest("tr")!;
    const wide = [...row.querySelectorAll("td")].find((td) => td.nextElementSibling?.textContent?.startsWith("#302"))!;
    // Two plain words in the name's style: no chip border, no kind (NB files it by neither), nothing for a screen reader to add.
    const spans = [...wide.querySelectorAll("span span")];
    expect(spans.map((el) => el.textContent)).toEqual(["Variation", "Image"]);
    for (const el of spans) {
      expect(el.className).toBe("text-ink-2");
    }
    expect(wide.querySelector(".nb-pick-chip, .sr-only")).toBeNull();
    expect(wide.textContent).toBe("VariationImage");
  });

  it("leads a Condensed row with its own Variant column, before No., and keeps the set title and serial in the Set cell", async () => {
    renderPick();
    const table = await screen.findByRole("table", { name: "Cards to pull" });
    fireEvent.click(option("Condensed"));
    const heads = [...table.querySelectorAll("thead th")].map((th) => th.textContent?.replace(/\s+/g, " ").trim());
    expect(heads.indexOf("Variant")).toBe(heads.indexOf("No.") - 1);
    const cells = [...(await rowOf(/^Pulled #150 Paul Skenes/)).querySelectorAll("td")];
    const no = cells.findIndex((td) => td.textContent === "#150");
    expect(cells[no - 1].textContent).toContain("Base");
    const schlittler = [...(await rowOf(/^Pulled #111 Cam Schlittler/)).querySelectorAll("td")];
    const at = schlittler.findIndex((td) => td.textContent === "#111");
    expect(schlittler[at - 1].textContent).toContain("Gold Foil");
    expect(schlittler[at - 1].textContent).not.toContain("1187/2026");
    expect(schlittler.slice(at + 1).some((td) => td.textContent?.includes("1187/2026"))).toBe(true);
  });

  it("puts the Not in Neon Binder chip in the Set cell on a Condensed row, not in the Player or Variant cell, with no note (NEO-590)", async () => {
    renderPick();
    await screen.findByRole("table", { name: "Cards to pull" });
    fireEvent.click(option("Condensed"));
    const nabers = await rowOf(/^Pulled 2024 Score #302, Malik Nabers/);
    const chips = [...nabers.querySelectorAll(".nb-pick-chip")].filter((el) => el.textContent?.startsWith("Not in Neon Binder"));
    // One in the wide Set cell and one in the phone's single cell (the other is hidden by CSS).
    expect(chips).toHaveLength(2);
    const [wide, phone] = chips;
    // Wide: the Set cell; the variant chip has its own cell before the number, and the Player cell holds neither.
    const setCell = wide.closest("td")!;
    expect(within(setCell).queryByText("Base", { exact: true })).toBeNull();
    const variantCell = [...nabers.querySelectorAll("td")].find((td) => td.nextElementSibling?.textContent?.startsWith("#302"))!;
    expect(within(variantCell).getByText("Base", { exact: true })).toBeTruthy();
    expect(variantCell).not.toBe(setCell);
    const playerCell = within(nabers).getAllByText("Malik Nabers")[0].closest("td")!;
    expect(playerCell).not.toBe(setCell);
    expect(playerCell.textContent).not.toContain("Not in Neon Binder");
    // The phone's one cell leads with the variant, then the number, as Spacious's does; the chip sits in its Set stack.
    const phoneCell = phone.closest("td")!;
    const lead = phoneCell.querySelector("span.flex-wrap")!;
    expect(lead.textContent).toMatch(/^Base.*#302/);
    // The phone's stack keeps the chip its own width (items-start), as the wide cell does.
    expect(phone.parentElement?.className).toContain("items-start");
    expect(wide.parentElement?.className).toContain("items-start");
    // Not one of the nowrap marker chips: it carries no whitespace override of its own.
    expect(wide.parentElement?.className).not.toContain("whitespace-nowrap");
    expect(wide.className).not.toContain("whitespace-normal");
    // The chip is the whole message: no note, and the explanation stays on the chip.
    expect(within(nabers).queryByText("Neon Binder couldn't match this line. Check the sales platform.")).toBeNull();
    expect(wide.getAttribute("title")).toBe("No copy here. Go by the listing.");
    expect(wide.textContent).toBe("Not in Neon Binder. No copy here. Go by the listing.");
    // The other marker chips stay in the Player cell under the nowrap wrapper.
    const others = [...document.querySelectorAll(".nb-pick-chip")].filter(
      (el) => !el.textContent?.startsWith("Not in Neon Binder") && el.parentElement?.className.includes("flex-wrap") && el.parentElement.className.includes("whitespace-nowrap"),
    );
    expect(others.length).toBeGreaterThan(0);
  });

  it("keeps a slab's grade and cert together, and joins up to two orders with a comma on a wide Condensed row (NEO-598)", async () => {
    renderPick();
    await screen.findByRole("table", { name: "Cards to pull" });
    fireEvent.click(option("Condensed"));
    const slab = [...document.querySelectorAll("tr")].find((tr) => /Cert /.test(tr.textContent ?? ""))!;
    const grade = [...slab.querySelectorAll("span")].find((el) => /^Cert /.test(el.textContent ?? ""))!;
    // Inline beside the grade on a wide screen, stacked under it on a phone. NEO-753: each piece stays
    // whole, and a real space between them is the one place short of 62rem of room they may part.
    expect(grade.className).toContain("md:whitespace-nowrap");
    expect(grade.previousSibling?.textContent).toBe(" ");
    expect((grade.previousElementSibling as HTMLElement).className).toContain("md:whitespace-nowrap");
    expect(grade.parentElement?.className).toContain("@min-[62rem]:whitespace-nowrap");
    expect(grade.parentElement?.className).toContain("max-md:flex-col");
    // Two orders (Skenes: BSC and eBay) read "BSC 88213, eBay 12-3456" on one nowrap line.
    const skenes = await rowOf(/^Pulled #150 Paul Skenes/);
    const orderCell = [...skenes.querySelectorAll("td")].find((td) => td.textContent?.includes("eBay 12-3456") && !td.className.split(/\s+/).includes("md:hidden"))!;
    expect(orderCell.textContent).toMatch(/BSC 88213,\s*eBay 12-3456/);
    // (NEO-753: short of 62rem of room the two may wrap between orders, so the nowrap starts there.)
    expect(orderCell.firstElementChild?.className).toContain("@min-[62rem]:whitespace-nowrap");
  });

  it("is one Tab stop: the checked option; the arrow keys, Home and End move and pick", async () => {
    renderPick();
    await screen.findByRole("table", { name: "Cards to pull" });
    expect(option("Spacious").tabIndex).toBe(0);
    expect(option("Condensed").tabIndex).toBe(-1);
    act(() => option("Spacious").focus());
    fireEvent.keyDown(option("Spacious"), { key: "ArrowRight" });
    expect(option("Condensed").getAttribute("aria-checked")).toBe("true");
    expect(document.activeElement).toBe(option("Condensed"));
    expect(option("Condensed").tabIndex).toBe(0);
    expect(option("Spacious").tabIndex).toBe(-1);
    // Wraps round, both ways.
    fireEvent.keyDown(option("Condensed"), { key: "ArrowDown" });
    expect(option("Spacious").getAttribute("aria-checked")).toBe("true");
    fireEvent.keyDown(option("Spacious"), { key: "ArrowUp" });
    expect(option("Condensed").getAttribute("aria-checked")).toBe("true");
    fireEvent.keyDown(option("Condensed"), { key: "Home" });
    expect(option("Spacious").getAttribute("aria-checked")).toBe("true");
    expect(document.activeElement).toBe(option("Spacious"));
    fireEvent.keyDown(option("Spacious"), { key: "End" });
    expect(option("Condensed").getAttribute("aria-checked")).toBe("true");
    fireEvent.keyDown(option("Condensed"), { key: "ArrowLeft" });
    expect(option("Spacious").getAttribute("aria-checked")).toBe("true");
    expect(window.localStorage.getItem(PICK_DENSITY_KEY)).toBe("spacious");
  });

  it("keeps the check's slot on both options, so the switch never changes width", async () => {
    renderPick();
    await screen.findByRole("table", { name: "Cards to pull" });
    for (const name of ["Spacious", "Condensed"] as const) {
      const icon = option(name).querySelector("svg")!;
      expect(icon).toBeTruthy();
      expect(icon.getAttribute("aria-hidden")).toBe("true");
      expect(icon.getAttribute("class")).toContain(name === "Spacious" ? "size-4" : "invisible");
    }
    fireEvent.click(option("Condensed"));
    expect(option("Spacious").querySelector("svg")!.getAttribute("class")).toContain("invisible");
    expect(option("Condensed").querySelector("svg")!.getAttribute("class")).not.toContain("invisible");
  });
});

describe("a Pick List cut short", () => {
  it("says so above the list when the store holds more than it handed over, and not otherwise", async () => {
    const { DemoPickListProvider, DEMO_PICK_DATA } = await import("./demoPickStore");
    const { default: PickListTab } = await import("./PickListTab");
    const { CollectionModeProvider } = await import("../mode");
    const NOTE = "Your Pick List is too long to show at once, so it starts with your oldest orders. Pull these and the rest will show up.";
    const show = (truncated: boolean) =>
      render(
        <Theme>
          <MemoryRouter initialEntries={["/inventory?tab=pick"]}>
            <CollectionModeProvider mode="app" surface="inventory">
              <DemoPickListProvider data={{ ...DEMO_PICK_DATA, truncated }}>
                <PickListTab />
              </DemoPickListProvider>
            </CollectionModeProvider>
          </MemoryRouter>
        </Theme>,
      );
    show(true);
    const region = screen.getByRole("region", { name: "Pick List" });
    expect(within(region).getByText(NOTE)).toBeTruthy();
    cleanup();
    show(false);
    expect(screen.queryByText(NOTE)).toBeNull();
    expect(screen.getByRole("region", { name: "Pick List" })).toBeTruthy();
  });
});

describe("a store that saves to a server", () => {
  it("says Saving… until the mark lands, then Pulled; a failed save says so", async () => {
    const { DEMO_PICK_DATA } = await import("./demoPickStore");
    const { default: PickListTab } = await import("./PickListTab");
    const { CollectionModeProvider } = await import("../mode");
    const { PickListStoreContext } = await import("./store");
    const { PageApiContext } = await import("../pageApi");
    const notify = vi.fn();
    let settle: { resolve: () => void; reject: (e: Error) => void } | null = null;
    const store = {
      kind: "convex" as const,
      data: DEMO_PICK_DATA,
      pulled: new Set<string>(),
      setPulled: () =>
        new Promise<void>((resolve, reject) => {
          settle = { resolve, reject };
        }),
    };
    render(
      <Theme>
        <MemoryRouter initialEntries={["/inventory?tab=pick"]}>
          <CollectionModeProvider mode="app" surface="inventory">
            <PageApiContext.Provider value={{ notify, inform: vi.fn() } as never}>
              <PickListStoreContext.Provider value={store}>
                <PickListTab />
              </PickListStoreContext.Provider>
            </PageApiContext.Provider>
          </CollectionModeProvider>
        </MemoryRouter>
      </Theme>,
    );
    const toggles = screen.getAllByRole("button", { name: /^Pulled #/ });
    fireEvent.click(toggles[0]);
    expect(notify).toHaveBeenLastCalledWith("Saving…", expect.any(Function));
    await act(async () => settle!.resolve());
    expect(notify.mock.lastCall?.[0]).toMatch(/^Pulled #/);

    fireEvent.click(toggles[1]);
    expect(notify).toHaveBeenLastCalledWith("Saving…", expect.any(Function));
    await act(async () => settle!.reject(new Error("offline")));
    expect(notify).toHaveBeenLastCalledWith("That pull didn't save. Try it again.");
  });
});

describe("a store that saves to a server: more than one save", () => {
  type Job = { ids: readonly string[]; on: boolean; resolve: () => void; reject: (e: Error) => void };
  async function mountSaving(pulledAll: boolean) {
    const { DEMO_PICK_DATA } = await import("./demoPickStore");
    const { default: PickListTab } = await import("./PickListTab");
    const { CollectionModeProvider } = await import("../mode");
    const { PickListStoreContext } = await import("./store");
    const { PageApiContext } = await import("../pageApi");
    const notify = vi.fn();
    const jobs: Job[] = [];
    const store = {
      kind: "convex" as const,
      data: DEMO_PICK_DATA,
      pulled: new Set<string>(pulledAll ? DEMO_PICK_DATA.lines.map((l) => l.id) : []),
      setPulled: (ids: readonly string[], on: boolean) =>
        new Promise<void>((resolve, reject) => jobs.push({ ids, on, resolve, reject })),
    };
    render(
      <Theme>
        <MemoryRouter initialEntries={["/inventory?tab=pick"]}>
          <CollectionModeProvider mode="app" surface="inventory">
            <PageApiContext.Provider value={{ notify, inform: vi.fn() } as never}>
              <PickListStoreContext.Provider value={store}>
                <PickListTab />
              </PickListStoreContext.Provider>
            </PageApiContext.Provider>
          </CollectionModeProvider>
        </MemoryRouter>
      </Theme>,
    );
    return { notify, jobs, toggles: screen.getAllByRole("button", { name: /^Pulled #/ }) };
  }

  it("a failed put-back says it didn't go back, not that the pull didn't save", async () => {
    const { notify, jobs, toggles } = await mountSaving(true);
    fireEvent.click(toggles[0]);
    expect(jobs[0].on).toBe(false);
    await act(async () => jobs[0].reject(new Error("offline")));
    expect(notify).toHaveBeenLastCalledWith("That one didn't go back on the list. Try it again.");
  });

  it("a mark that lands after a newer one began stays quiet; the newer one has the last word", async () => {
    const { notify, jobs, toggles } = await mountSaving(false);
    fireEvent.click(toggles[0]);
    fireEvent.click(toggles[1]);
    expect(jobs).toHaveLength(2);
    await act(async () => jobs[0].resolve());
    expect(notify).toHaveBeenLastCalledWith("Saving…", expect.any(Function));
    await act(async () => jobs[1].resolve());
    expect(notify.mock.lastCall?.[0]).toMatch(/^Pulled #/);
  });

  it("a failed save speaks even when a newer mark has begun", async () => {
    const { notify, jobs, toggles } = await mountSaving(false);
    fireEvent.click(toggles[0]);
    fireEvent.click(toggles[1]);
    await act(async () => jobs[0].reject(new Error("offline")));
    expect(notify).toHaveBeenLastCalledWith("That pull didn't save. Try it again.");
  });

  it("Undo during Saving… asks the store to flip the same lines back, and a failed Undo says so", async () => {
    const { notify, jobs, toggles } = await mountSaving(false);
    fireEvent.click(toggles[0]);
    const undo = notify.mock.lastCall![1] as () => void;
    await act(async () => undo());
    expect(jobs).toHaveLength(2);
    expect(jobs[1].ids).toEqual(jobs[0].ids);
    expect(jobs[1].on).toBe(false);
    await act(async () => jobs[1].reject(new Error("offline")));
    expect(notify).toHaveBeenLastCalledWith("That one didn't go back on the list. Try it again.");
  });
});

describe("the signed-in Pick List's ways out", () => {
  async function show(data: Partial<import("./types").PickListData>, withSales: boolean, url = "/inventory?tab=pick") {
    const { DemoPickListProvider, DEMO_PICK_DATA } = await import("./demoPickStore");
    const { default: PickListTab } = await import("./PickListTab");
    const { CollectionModeProvider } = await import("../mode");
    const { CollectionStoreContext } = await import("../data/store");
    const { REAL_CAPABILITIES } = await import("../data/types");
    const { stubListing } = await import("../inventory/listing/stubListing");
    const store = { kind: "convex", capabilities: REAL_CAPABILITIES, listing: stubListing() } as never;
    const tab = (
      <DemoPickListProvider data={{ ...DEMO_PICK_DATA, ...data }}>
        <PickListTab />
      </DemoPickListProvider>
    );
    render(
      <Theme>
        <MemoryRouter initialEntries={[url]}>
          <CollectionModeProvider mode="app" surface="inventory">
            {withSales ? <CollectionStoreContext.Provider value={store}>{tab}</CollectionStoreContext.Provider> : tab}
          </CollectionModeProvider>
        </MemoryRouter>
      </Theme>,
    );
    return screen.getByRole("region", { name: "Pick List" });
  }

  it("NEO-979: a copy's title add-on is on its row in both sizes, in its tick's name and under its bigger picture", async () => {
    const { DEMO_PICK_DATA } = await import("./demoPickStore");
    const sample = DEMO_PICK_DATA.lines.find((l) => l.card?.cardNumber === "27" && !l.grade)!;
    const line = { ...sample, id: "x-979", condition: "NM", serial: "1/1", label: "FOX silver dress" };
    const region = await show({ lines: [line] }, true);
    const tickName = "Pulled #27 Mike Trout, 2026 Topps Series 1, NM, 1/1, FOX silver dress";
    for (const size of ["Spacious", "Condensed"] as const) {
      fireEvent.click(within(region).getByRole("radio", { name: size }));
      const row = within(region).getByRole("button", { name: tickName }).closest("tr")!;
      // Twice: the wide screen's cell and the phone's stacked line.
      expect(within(row).getAllByText("FOX silver dress", { exact: true })).toHaveLength(2);
    }
    fireEvent.click(within(region).getByRole("button", { name: /^Bigger picture of #27 Mike Trout/ }));
    expect(screen.getByRole("dialog").textContent).toContain("NM, numbered 1/1, FOX silver dress");
  });

  it("nothing to pull: no progress bar or Print, and links to Sales and the Inventory list", async () => {
    const region = await show({ lines: [] }, true);
    expect(within(region).getByText("Nothing to pull. Go sell something rad.")).toBeTruthy();
    expect(within(region).queryByRole("button", { name: /^Print/ })).toBeNull();
    expect(region.querySelector(".bg-neon-green")).toBeNull();
    expect(within(region).getByRole("link", { name: "See what sold" }).getAttribute("href")).toBe("/inventory?tab=sales");
    expect(within(region).getByRole("link", { name: "open your inventory" }).getAttribute("href")).toBe("/inventory?tab=cards");
    cleanup();
    // No Sales tab (the demo): only the Inventory list.
    const demo = await show({ lines: [] }, false);
    expect(within(demo).queryByRole("link", { name: "See what sold" })).toBeNull();
    expect(within(demo).getByRole("link", { name: "Open your inventory" })).toBeTruthy();
  });

  it("a listed row keeps every variant word, its sport on Can't find it, and a twin divider reads apart", async () => {
    const { DEMO_PICK_DATA } = await import("./demoPickStore");
    const order = { id: "ox", venue: "BSC", number: "99001" };
    const base = { quantity: 1, condition: "NM", order, card: null, sportCode: null, problem: "Neon Binder couldn't match this line. Check the sales platform." };
    const extra = [
      {
        ...base,
        id: "x-variation",
        listingTitle: "2024 Score Variation #302 · Malik Nabers",
        // A word NB does not file by, joined to the demo's 2024 Score by sport name.
        listed: { sportName: "Football", year: 2024, season: "2024", setName: "Score", players: "Malik Nabers", cardNumber: "302", variantWord: "Variation" },
      },
      {
        ...base,
        id: "x-twin",
        listingTitle: "2024 Score #9 · Someone",
        // Resolved to a sport row no NB set on the list carries: its own divider, titled like NB's.
        listed: { sportId: "sp-other", sportName: "Football", sportCode: "FB", year: 2024, season: "2024", setName: "Score", players: "Someone", cardNumber: "9" },
      },
      {
        ...base,
        id: "x-thin",
        listingTitle: "Hockey only · Somebody",
        listed: { sportName: "Hockey", players: "Somebody" },
      },
    ];
    const region = await show({ lines: [...DEMO_PICK_DATA.lines, ...extra] }, true);
    const variation = within(region).getByRole("button", { name: "Pulled 2024 Score Variation #302, Malik Nabers, not in Neon Binder, BSC 99001" }).closest("tr")!;
    // The listing's own word, never a Base chip it did not say.
    expect(within(variation).getAllByText("Variation", { exact: true }).length).toBeGreaterThan(0);
    expect(within(variation).queryByText("Base", { exact: true })).toBeNull();
    // With a Sales tab, the chip points at the order link.
    const chip = within(variation).getAllByText("Not in Neon Binder", { exact: true })[0].parentElement!;
    expect(chip.getAttribute("title")).toBe("No copy here. Go by the listing; the order link has the photo.");
    // NB's 2024 Score heading stays plain; the listing's own reads apart.
    expect(within(region).getByRole("heading", { level: 3, name: "2024 Score" })).toBeTruthy();
    expect(within(region).getByRole("heading", { level: 3, name: "2024 Score, not matched to a set" })).toBeTruthy();
    // Can't find it shows the listing's sport.
    const thin = within(region).getByRole("button", { name: "Pulled Hockey only, Somebody, not in Neon Binder, BSC 99001" }).closest("tr")!;
    expect(thin.closest("tbody")!.textContent).toContain("Can't find it");
    expect(within(thin).getAllByText("Hockey", { exact: true }).length).toBeGreaterThan(0);
  });

  it("NEO-520: an eBay line known only by its title files under Other as a sale NB didn't list, named by the title and its order, with no Not in NB chip", async () => {
    const { DEMO_PICK_DATA } = await import("./demoPickStore");
    const title = "Vintage binder lot";
    const extra = {
      id: "x-title",
      quantity: 1,
      condition: "",
      order: { id: "oe", venue: "eBay", number: "27-11111-22222" },
      card: null,
      sportCode: null,
      listingTitle: title,
      listed: { title },
      problem: "Neon Binder didn't list this one. Check the sales platform.",
    };
    const region = await show({ lines: [...DEMO_PICK_DATA.lines, extra] }, true);
    const toggle = within(region).getByRole("button", { name: `Pulled ${title}, not in Neon Binder, eBay 27-11111-22222` });
    const row = toggle.closest("tr")!;
    expect(row.closest("tbody")!.textContent).toContain("Other");
    expect(row.closest("tbody")!.textContent).toContain("Sales Neon Binder didn't list");
    // The seller sees the title; the Not in NB chip belongs to rows the listing describes as a card.
    // Both row sizes name it by its title and keep its problem line (Spacious hides the note only
    // on a line the listing describes, where the Not in NB chip says it).
    for (const size of ["Spacious", "Condensed"] as const) {
      fireEvent.click(within(region).getByRole("radio", { name: size }));
      const line = within(region).getByRole("button", { name: `Pulled ${title}, not in Neon Binder, eBay 27-11111-22222` }).closest("tr")!;
      expect(within(line).getAllByText(title).length).toBeGreaterThan(0);
      expect(within(line).getAllByText("Neon Binder didn't list this one. Check the sales platform.").length).toBeGreaterThan(0);
      expect(within(line).queryByText("Not in Neon Binder", { exact: true })).toBeNull();
    }
  });

  it("NEO-590: a title row shows no card number, no Not in NB chip, keeps its problem line, and its sport and year file it", async () => {
    const { DEMO_PICK_DATA } = await import("./demoPickStore");
    const title = "2019 Zork Chrome #RC-77 Some Player";
    const problem = "Neon Binder didn't list this one. Check the sales platform.";
    const extra = {
      id: "x-590",
      quantity: 1,
      condition: "",
      order: { id: "oe", venue: "eBay", number: "27-11111-22222" },
      card: null,
      sportCode: null,
      listingTitle: title,
      listed: { title, titleSport: { id: "sp-zz", name: "Zorbball", code: "ZB" } },
      problem,
    };
    const region = await show({ lines: [...DEMO_PICK_DATA.lines, extra] }, true);
    for (const size of ["Spacious", "Condensed"] as const) {
      fireEvent.click(within(region).getByRole("radio", { name: size }));
      const row = within(region).getByRole("button", { name: `Pulled ${title}, not in Neon Binder, eBay 27-11111-22222` }).closest("tr")!;
      expect(row.closest("tbody")!.textContent).toContain("Sales Neon Binder didn't list");
      expect(within(row).queryByText("Not in Neon Binder", { exact: true })).toBeNull();
      // The title is the only place the number's "#" shows; no cell of its own carries it.
      expect([...row.querySelectorAll("td, th")].some((c) => c.textContent === "#RC-77")).toBe(false);
      expect(within(row).getAllByText(problem).length).toBeGreaterThan(0);
      expect(within(row).getAllByText("Zorbball", { exact: false }).length).toBeGreaterThan(0);
    }
    expect(within(region).getByRole("option", { name: "2019" })).toBeTruthy();
  });

  it("NEO-590: a title row with no year adds no Year option", async () => {
    const { DEMO_PICK_DATA } = await import("./demoPickStore");
    const noYear = (id: string, title: string) => ({
      id,
      quantity: 1,
      condition: "",
      order: { id: "oe", venue: "eBay", number: "27-1" },
      card: null,
      sportCode: null,
      listingTitle: title,
      listed: { title },
      problem: "Neon Binder didn't list this one. Check the sales platform.",
    });
    const region = await show({ lines: [...DEMO_PICK_DATA.lines, noYear("y1", "Binder lot A")] }, true);
    const year = within(region).getByRole("combobox", { name: "Year" });
    const values = [...year.querySelectorAll("option")].map((o) => o.textContent);
    expect(values.every((v) => v === "Every year" || /^\d{4}$/.test(v ?? ""))).toBe(true);
  });

  it("NEO-520: a 200-character title with no spaces wraps in the wide cell and the phone's cell (WCAG 1.4.10)", async () => {
    const { DEMO_PICK_DATA } = await import("./demoPickStore");
    const title = "X".repeat(200);
    const extra = {
      id: "x-long",
      quantity: 1,
      condition: "",
      order: { id: "oe", venue: "eBay", number: "27-11111-22222" },
      card: null,
      sportCode: null,
      listingTitle: title,
      listed: { title },
      problem: "Neon Binder didn't list this one. Check the sales platform.",
    };
    const region = await show({ lines: [...DEMO_PICK_DATA.lines, extra] }, true);
    fireEvent.click(within(region).getByRole("radio", { name: "Spacious" }));
    const cells = within(region).getAllByText(title);
    expect(cells).toHaveLength(2);
    for (const cell of cells) expect(cell.className).toContain("wrap-anywhere");
    // NEO-598: Condensed wraps it too (nothing is clipped), on a wide screen and a phone.
    fireEvent.click(within(region).getByRole("radio", { name: "Condensed" }));
    const condensed = within(region).getAllByText(title);
    expect(condensed).toHaveLength(2);
    for (const cell of condensed) expect(cell.className).toContain("wrap-anywhere");
  });

  it("NEO-520: grouped by order, an order holding a line NB didn't list counts items, and an all-card order counts cards", async () => {
    const { DEMO_PICK_DATA } = await import("./demoPickStore");
    const order = { id: "oe", venue: "eBay", number: "27-11111-22222" };
    const lost = (id: string) => ({
      id,
      quantity: 1,
      condition: "",
      order,
      card: null,
      sportCode: null,
      listingTitle: `Lot ${id}`,
      listed: { title: `Lot ${id}` },
      problem: "Neon Binder didn't list this one. Check the sales platform.",
    });
    const region = await show({ lines: [...DEMO_PICK_DATA.lines, lost("a"), lost("b")] }, true, "/inventory?tab=pick&pgroup=order");
    const countOf = (name: string) => within(region).getByRole("heading", { level: 3, name }).parentElement!.textContent!.slice(name.length);
    for (const size of ["Spacious", "Condensed"] as const) {
      fireEvent.click(within(region).getByRole("radio", { name: size }));
      expect(countOf("eBay 27-11111-22222")).toBe("2 items");
      // An order with one line NB didn't list beside its cards still counts items (the demo's eBay 12-3502).
      expect(countOf("eBay 12-3502")).toMatch(/^\d+ items?$/);
      // Every line a card: cards, as before.
      expect(countOf("eBay 12-3456")).toMatch(/^\d+ cards?$/);
    }
  });

  it("NEO-590: a sport's Sales NB didn't list band counts items, never cards, while an NB set's band still counts cards", async () => {
    const { DEMO_PICK_DATA } = await import("./demoPickStore");
    const order = { id: "oe", venue: "eBay", number: "27-11111-22222" };
    const titled = (id: string, sport: { id: string; name: string; code: string | null } | null) => ({
      id,
      quantity: 1,
      condition: "",
      order,
      card: null,
      sportCode: null,
      listingTitle: `2021 Lot ${id}`,
      listed: { title: `2021 Lot ${id}`, titleSport: sport },
      problem: "Neon Binder didn't list this one. Check the sales platform.",
    });
    const zz = { id: "sp-zz", name: "Zorbball", code: "ZB" };
    const region = await show({ lines: [...DEMO_PICK_DATA.lines, titled("a", zz), titled("b", zz), titled("c", null)] }, true);
    for (const size of ["Spacious", "Condensed"] as const) {
      fireEvent.click(within(region).getByRole("radio", { name: size }));
      const heads = within(region).getAllByRole("heading", { level: 3 });
      const band = (sport: string) => {
        const head = heads.find((h) => h.closest("tr")?.textContent?.includes("Sales Neon Binder didn't list") && h.closest("tr")?.textContent?.includes(sport));
        return head!.closest("tr")!.textContent!;
      };
      expect(band("Zorbball")).toMatch(/list2 items$/);
      expect(band("Other")).toMatch(/list1 item$/);
      expect(band("Zorbball")).not.toMatch(/card/i);
      expect(band("Other")).not.toMatch(/card/i);
      // A band of NB's own set still counts cards.
      const nbBand = heads.map((h) => h.closest("tr")!.textContent!).find((t) => /\d+ cards?$/.test(t) && !t.includes("Sales Neon Binder didn't list"));
      expect(nbBand).toBeTruthy();
    }
  });

  it("NEO-590: each sport's Sales NB didn't list heading names its sport, its group header keeps the whole reading, and the row's sport chip is skipped by a screen reader", async () => {
    const { DEMO_PICK_DATA } = await import("./demoPickStore");
    const order = { id: "oe", venue: "eBay", number: "27-11111-22222" };
    const titled = (id: string, sport: { id: string; name: string; code: string | null } | null) => ({
      id,
      quantity: 1,
      condition: "",
      order,
      card: null,
      sportCode: null,
      listingTitle: `2021 Lot ${id}`,
      listed: { title: `2021 Lot ${id}`, titleSport: sport },
      problem: "Neon Binder didn't list this one. Check the sales platform.",
    });
    const zz = { id: "sp-zz", name: "Zorbball", code: "ZB" };
    const region = await show({ lines: [...DEMO_PICK_DATA.lines, titled("a", zz), titled("c", null)] }, true);
    for (const size of ["Spacious", "Condensed"] as const) {
      fireEvent.click(within(region).getByRole("radio", { name: size }));
      // Two bands share the words; the headings tell them apart without an aria-label.
      expect(within(region).getByRole("heading", { level: 3, name: "Zorbball Sales Neon Binder didn't list" })).toBeTruthy();
      expect(within(region).getByRole("heading", { level: 3, name: "Other Sales Neon Binder didn't list" })).toBeTruthy();
      expect(within(region).queryByRole("heading", { level: 3, name: "Sales Neon Binder didn't list" })).toBeNull();
      expect(within(region).getByRole("rowheader", { name: /^Zorbball Sales Neon Binder didn't list 1 item$/ })).toBeTruthy();
      expect(within(region).getByRole("rowheader", { name: /^Other Sales Neon Binder didn't list 1 item$/ })).toBeTruthy();
      // The row's own sport chip repeats the band: visible, but not read out again.
      const row = within(region).getByRole("button", { name: /Lot a/ }).closest("tr")!;
      // (The wide cell and the phone's one cell each carry it; CSS shows one.)
      const chips = within(row as HTMLElement).getAllByText("Zorbball", { exact: true });
      expect(chips.length).toBeGreaterThan(0);
      for (const chip of chips) expect(chip.getAttribute("aria-hidden")).toBe("true");
      expect(within(row as HTMLElement).queryByRole("heading")).toBeNull();
    }
  });

  it("NEO-590: a sport's Sales NB didn't list heading says it is not matched to a set when an NB set on the list carries the same title", async () => {
    const { DEMO_PICK_DATA } = await import("./demoPickStore");
    const order = { id: "oe", venue: "eBay", number: "27-11111-22222" };
    const hockey = DEMO_PICK_DATA.lines.find((l) => l.card?.set.sport.name === "Hockey")!;
    // An NB set whose label ("<season> <name>") reads exactly like the title band's.
    const twinSet = { ...hockey.card!.set, id: "twin-set", season: "Sales", name: "Neon Binder didn't list" };
    const nbTwin = { ...hockey, id: "nb-twin", card: { ...hockey.card!, id: "nb-twin-card", set: twinSet } };
    const titled = {
      id: "t1",
      quantity: 1,
      condition: "",
      order,
      card: null,
      sportCode: null,
      listingTitle: "Lot t1",
      listed: { title: "Lot t1", titleSport: null },
      problem: "Neon Binder didn't list this one. Check the sales platform.",
    };
    const region = await show({ lines: [...DEMO_PICK_DATA.lines, nbTwin, titled] }, true);
    for (const size of ["Spacious", "Condensed"] as const) {
      fireEvent.click(within(region).getByRole("radio", { name: size }));
      expect(within(region).getByRole("heading", { level: 3, name: "Other Sales Neon Binder didn't list, not matched to a set" })).toBeTruthy();
      // NB's own set of that name stays plain.
      expect(within(region).getByRole("heading", { level: 3, name: "Sales Neon Binder didn't list" })).toBeTruthy();
    }
  });

  it("NEO-590: grouped by order, a title row's sport chip is read out, since no band above it names the sport", async () => {
    const { DEMO_PICK_DATA } = await import("./demoPickStore");
    const extra = {
      id: "x-590-order",
      quantity: 1,
      condition: "",
      order: { id: "oe", venue: "eBay", number: "27-11111-22222" },
      card: null,
      sportCode: null,
      listingTitle: "2021 Lot order-chip",
      listed: { title: "2021 Lot order-chip", titleSport: { id: "sp-zz", name: "Zorbball", code: "ZB" } },
      problem: "Neon Binder didn't list this one. Check the sales platform.",
    };
    const region = await show({ lines: [...DEMO_PICK_DATA.lines, extra] }, true, "/inventory?tab=pick&pgroup=order");
    for (const size of ["Spacious", "Condensed"] as const) {
      fireEvent.click(within(region).getByRole("radio", { name: size }));
      const row = within(region).getByRole("button", { name: /Lot order-chip/ }).closest("tr")!;
      // (The wide cell and the phone's one cell each carry it; CSS shows one.)
      const chips = within(row as HTMLElement).getAllByText("Zorbball", { exact: true });
      expect(chips.length).toBeGreaterThan(0);
      for (const chip of chips) expect(chip.getAttribute("aria-hidden")).toBeNull();
    }
  });

  it("a line NB couldn't match names its order, and its order opens that sale on the Sales tab", async () => {
    const region = await show({}, true);
    // The toggle carries the order: two orders' strays never read alike.
    expect(
      within(region).getByRole("button", { name: /^Pulled 2025 Bowman Chrome Prospects #BCP-77 Auto, BSC 88257$/ }),
    ).toBeTruthy();
    // The wide cell and the phone's one cell each carry it; CSS shows one.
    for (const link of within(region).getAllByRole("link", { name: "BSC 88257 on your Sales tab" })) {
      expect(link.getAttribute("href")).toBe("/inventory?tab=sales&sorder=o7");
    }
    // A matched card's order stays plain text.
    expect(within(region).queryByRole("link", { name: /^eBay 12-3456/ })).toBeNull();
  });
});

// NEO-500: two states the live data cannot put on screen in the E2E specs (the
// list is cut at 1000 lines; a "Box not recorded" line needs a sale applied
// before boxes were tracked, and the test order hop never makes one). axe-core
// runs here on the real component. jsdom paints nothing, so contrast (and so
// light vs dark) is the one thing this cannot check: those two notices reuse
// the info and plain-ink roles that the E2E specs' axe passes already cover.
//
// Axe and the component graph are heavy on a loaded runner, so they are loaded
// once in beforeAll (its own 60 s budget, not the first test's 5 s), and these
// tests get a scoped 30 s. axe-core refuses a second run while one is going,
// so a run that outlives a timed-out test is awaited before the next starts.
describe("the Pick List's rare states pass axe", { timeout: 30_000 }, () => {
  let lastAxeRun: Promise<unknown> = Promise.resolve();
  beforeAll(async () => {
    await import("axe-core");
    await import("./demoPickStore");
    await import("./PickListTab");
    await import("../mode");
  }, 60_000);

  async function violationsFor(data: Partial<import("./types").PickListData>, url: string) {
    const axe = (await import("axe-core")).default;
    const { DemoPickListProvider, DEMO_PICK_DATA } = await import("./demoPickStore");
    const { default: PickListTab } = await import("./PickListTab");
    const { CollectionModeProvider } = await import("../mode");
    await lastAxeRun.catch(() => {});
    const { container } = render(
      <Theme>
        <MemoryRouter initialEntries={[url]}>
          <CollectionModeProvider mode="app" surface="inventory">
            <DemoPickListProvider data={{ ...DEMO_PICK_DATA, ...data }}>
              <PickListTab />
            </DemoPickListProvider>
          </CollectionModeProvider>
        </MemoryRouter>
      </Theme>,
    );
    const region = screen.getByRole("region", { name: "Pick List" });
    const run = axe.run(container, {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
      rules: { "color-contrast": { enabled: false } },
    });
    lastAxeRun = run;
    const results = await run;
    return { region, violations: results.violations.map((v) => `${v.id}: ${v.nodes.length}`) };
  }

  it("the notice that the list is cut short", async () => {
    const { region, violations } = await violationsFor({ truncated: true }, "/inventory?tab=pick");
    expect(within(region).getByText(/^Your Pick List is too long to show at once/)).toBeTruthy();
    expect(violations).toEqual([]);
  });

  it("the Not in a box and Can't find it stops in By the Box", async () => {
    const notInBox = await violationsFor({}, "/inventory?tab=pick&pv=box&pbox=not-in-box");
    expect(within(notInBox.region).getByRole("heading", { level: 3, name: "Not in a box · 1 to pull" })).toBeTruthy();
    expect(notInBox.violations).toEqual([]);
    cleanup();
    const cantFind = await violationsFor({}, "/inventory?tab=pick&pv=box&pbox=cant-find");
    expect(within(cantFind.region).getByRole("heading", { level: 3, name: "Last stop · Can't find it · 2 to pull" })).toBeTruthy();
    expect(cantFind.violations).toEqual([]);
  });

  it("the Box not recorded stop in By the Box", async () => {
    const { DEMO_PICK_DATA } = await import("./demoPickStore");
    // Every matched card sold before NB kept track of boxes.
    const lines = DEMO_PICK_DATA.lines.map((l) => (l.card ? { ...l, boxUnrecorded: true as const, spot: undefined } : l));
    const { region, violations } = await violationsFor({ lines }, "/inventory?tab=pick&pv=box");
    expect(within(region).getByRole("heading", { level: 3, name: /^Box not recorded · \d+ to pull$/ })).toBeTruthy();
    expect(within(region).getByText("These sold before Neon Binder kept track of boxes. Look wherever you keep the set.")).toBeTruthy();
    expect(violations).toEqual([]);
  });
});

// NEO-598: Condensed's wide screen is a fixed-layout table, where a heading that spans more
// columns than there are adds an empty one and takes a share of the width. So every group
// heading spans exactly the columns the wide screen draws, with Qty and Slot on or off.
// (A By the Box stop with slots is one flat run with no group heading, so Slot is checked on
// the columns a row draws against the header; the headings are checked where they exist.)
describe("NEO-598: Condensed headings span the wide screen's columns", () => {
  type Line = import("./types").SaleLine;
  const wide = (el: Element) => !el.className.split(/\s+/).includes("md:hidden");
  // Qty shows where a row holds two or more: one line per card keeps it off; two copies put it on.
  const one = (lines: Line[]) => lines.filter((l, i) => !l.card || lines.findIndex((m) => m.card?.id === l.card?.id) === i).map((l) => ({ ...l, quantity: 1 }));
  const two = (lines: Line[]) => lines.map((l) => ({ ...l, quantity: 2 }));

  async function tablesFor(shape: (lines: Line[]) => Line[], url: string) {
    const { DemoPickListProvider, DEMO_PICK_DATA } = await import("./demoPickStore");
    const { default: PickListTab } = await import("./PickListTab");
    const { CollectionModeProvider } = await import("../mode");
    window.localStorage.setItem(PICK_DENSITY_KEY, "condensed");
    resetPickDensityForTests();
    render(
      <Theme>
        <MemoryRouter initialEntries={[url]}>
          <CollectionModeProvider mode="app" surface="inventory">
            <DemoPickListProvider data={{ ...DEMO_PICK_DATA, lines: shape([...DEMO_PICK_DATA.lines]) }}>
              <PickListTab />
            </DemoPickListProvider>
          </CollectionModeProvider>
        </MemoryRouter>
      </Theme>,
    );
    const region = await screen.findByRole("region", { name: "Pick List" });
    return within(region).getAllByRole("table");
  }

  const cases = [
    { qty: false, slot: false, url: "/inventory?tab=pick", shape: one },
    { qty: true, slot: false, url: "/inventory?tab=pick", shape: two },
    { qty: false, slot: true, url: "/inventory?tab=pick&pv=box", shape: one },
    { qty: true, slot: true, url: "/inventory?tab=pick&pv=box", shape: two },
  ];

  it.each(cases)("Qty $qty, Slot $slot: a row draws 8 + Qty + Slot columns, and a group heading spans as many", async ({ qty, slot, url, shape }) => {
    const tables = await tablesFor(shape, url);
    let met = 0;
    let headings = 0;
    for (const table of tables) {
      const headers = [...table.querySelectorAll("thead th")].filter(wide);
      const hasQty = headers.some((th) => th.textContent?.includes("Qty"));
      const hasSlot = headers.some((th) => th.textContent?.trim() === "Slot");
      if (hasQty !== qty || hasSlot !== slot) continue;
      const expected = 8 + (qty ? 1 : 0) + (slot ? 1 : 0);
      expect(headers).toHaveLength(expected);
      // Every data row draws as many wide columns (a listing with no number spans three of them).
      for (const row of table.querySelectorAll("tr.nb-pick-row")) {
        const drawn = [...row.querySelectorAll<HTMLTableCellElement>("td")].filter(wide).reduce((n, td) => n + td.colSpan, 0);
        expect(drawn).toBe(expected);
      }
      for (const head of table.querySelectorAll<HTMLTableCellElement>("th[scope='rowgroup']")) {
        expect(head.colSpan).toBe(expected);
        headings += 1;
      }
      met += 1;
    }
    // The case really met a table with these columns, and (off a flat box run) a heading to check.
    expect(met).toBeGreaterThan(0);
    if (!slot) expect(headings).toBeGreaterThan(0);
  });
});
