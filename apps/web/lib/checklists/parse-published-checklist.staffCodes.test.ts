/**
 * NEO-871 - a minor-league staff card prints a role code after the name ("Brett
 * Kennedy PC", "Jacoby Dale HC / TA", "Caitlin Haworth MP / N"). The trailing
 * run comes off the name before it is split into people, in every place the
 * parser reads a player: a free-text line, a delimited Player cell, the Last /
 * First Name columns and a bare name under a section heading; team cells are
 * never touched. NEO-915 (Jason, 2026-12-19: "we should store them all"): the
 * codes taken off are the card's claims: MGR is the `manager` claim, the rest
 * are `chips`, after the card-type chips.
 */
import { describe, expect, it } from "vitest";
import { STARTING_TAGS, nameTagSetOf, takeTrailingStaffCodes } from "@/lib/cards/staff-code-tokens";
import { MAX_CLAIMED_CHIPS } from "@/convex/lib/cardAttributes";
import { parsePublishedChecklist, parsePublishedChecklistCells } from "@/lib/testing/checklist-parse-starting-tags";

const players = (text: string) => parsePublishedChecklist(text).rows.map((r) => r.players);

describe("a staff card's trailing role codes in a free-text line", () => {
  it.each([
    ["1 Brett Kennedy PC - Dodgers", ["Brett Kennedy"]],
    ["2 Jacoby Dale HC / TA - Dodgers", ["Jacoby Dale"]],
    ["3 Caitlin Haworth MP / N", ["Caitlin Haworth"]],
    ["4 Brian Pozos CO", ["Brian Pozos"]],
    ["5 Mar-Kun / Rine-Chan / Zu-Chan MAS", ["Mar-Kun", "Rine-Chan", "Zu-Chan"]],
    ["6 Jose Caceres / Brett Kennedy PC", ["Jose Caceres", "Brett Kennedy"]],
  ])("%j reads %j", (line, names) => {
    expect(players(line)).toEqual([names]);
  });

  it("claims the codes it took, the card-type chips first", () => {
    const chips = (line: string) => parsePublishedChecklist(line).rows[0].chips;
    expect(chips("4 Brian Pozos CO")).toEqual(["CO"]);
    expect(chips("4 Brian Pozos HC / CO")).toEqual(["CO", "HC"]);
    expect(chips("1 Brett Kennedy PC")).toEqual(["PC"]);
    expect(chips("2 Jacoby Dale HC / TA - Dodgers")).toEqual(["HC", "TA"]);
    expect(chips("3 Caitlin Haworth MP / N")).toEqual(["MP", "N"]);
    expect(chips("5 Pat Smith LL PC")).toEqual(["LL", "PC"]);
    expect(chips("6 Mike Trout")).toBeUndefined();
  });

  it("MGR is the manager claim, not a chip", () => {
    const row = parsePublishedChecklist("7 Lena Valenzuela MGR / SAGM").rows[0];
    expect(row).toMatchObject({ players: ["Lena Valenzuela"], manager: true, chips: ["SAGM"] });
    const only = parsePublishedChecklist("8 Pete Rose MGR").rows[0];
    expect(only.manager).toBe(true);
    expect(only.chips).toBeUndefined();
  });
});

describe("a staff card's trailing role codes in a delimited Player cell", () => {
  const csv = (cell: string, team = "Dodgers") =>
    parsePublishedChecklist(`Number,Player,Team\n1,${cell},${team}`).rows[0];

  it.each([
    ["Brett Kennedy PC", ["Brett Kennedy"]],
    ["Jacoby Dale HC / TA", ["Jacoby Dale"]],
    ["Caitlin Haworth MP / N", ["Caitlin Haworth"]],
    ["Mar-Kun / Rine-Chan / Zu-Chan MAS", ["Mar-Kun", "Rine-Chan", "Zu-Chan"]],
    ["Jose Caceres / Brett Kennedy PC", ["Jose Caceres", "Brett Kennedy"]],
    // NEO-915: MGR always comes off.
    ["Lena Valenzuela MGR / SAGM", ["Lena Valenzuela"]],
  ])("%j reads %j", (cell, names) => {
    expect(csv(cell).players).toEqual(names);
  });

  it("keeps a lone trailing N, a code in the middle and lower or title case", () => {
    for (const cell of ["Pat Smith N", "Pat HC Smith", "HC Smith", "Pat Smith Mas", "Pat Smith Ga"]) {
      expect(csv(cell).players).toEqual([cell]);
    }
  });

  it("keeps a team card's row when a code follows its name and no team is given", () => {
    expect(csv("Kansas City Royals Team CO", "")).toMatchObject({
      players: [],
      cardName: "Kansas City Royals Team",
      chips: ["CO"],
    });
    expect(csv("Kansas City Royals Team HC", "")).toMatchObject({ cardName: "Kansas City Royals Team" });
    expect(csv("Mets TC CO", "")).toMatchObject({ players: [], cardName: "Mets" });
  });

  it("leaves a value that is only codes as it was", () => {
    expect(csv("HC / TA").players).toEqual(["HC", "TA"]);
    expect(csv("MP / N").players).toEqual(["MP", "N"]);
  });

  it("claims the codes, CO and the others, and never touches the team cell", () => {
    expect(csv("Brian Pozos CO")).toMatchObject({ players: ["Brian Pozos"], chips: ["CO"] });
    expect(csv("Brett Kennedy PC")).toMatchObject({ players: ["Brett Kennedy"], chips: ["PC"] });
    expect(csv("Jacoby Dale HC / TA")).toMatchObject({ players: ["Jacoby Dale"], chips: ["HC", "TA"] });
    expect(csv("Lena Valenzuela MGR / SAGM")).toMatchObject({ manager: true, chips: ["SAGM"] });
    expect(csv("Brett Kennedy PC", "Dallas Stars").teams).toEqual(["Dallas Stars"]);
    expect(csv("Brett Kennedy PC", "Sacramento Kings").teams).toEqual(["Sacramento Kings"]);
  });

  it("reads a huge cell in one pass, and reads the name out of it", () => {
    // The row-length guard skips a 250 000-character cell before the name is read...
    const huge = parsePublishedChecklist(`Number,Player,Team\n1,Smith${" HC /".repeat(50_000)},Dodgers`);
    expect(huge.rows).toEqual([]);
    expect(huge.skipped.map((s) => s.reason)).toEqual(["Longer than 2,000 characters"]);
    // ...so the take itself is asked directly: the same run, read to its name.
    const taken = takeTrailingStaffCodes(`Smith${" HC /".repeat(50_000)}`, nameTagSetOf(STARTING_TAGS));
    expect(taken).toEqual({ name: "Smith", codes: ["HC"] });
    // And a long cell under the guard comes through as the name and its one code.
    expect(csv(`Smith${" HC /".repeat(300)}`)).toMatchObject({ players: ["Smith"], chips: ["HC"] });
  });

  it("pins today's reading of a CO beside other codes and card-type chips (NEO-915)", () => {
    expect(csv("Brian Pozos CO PC")).toMatchObject({ players: ["Brian Pozos"], chips: ["CO", "PC"] });
    expect(csv("Brian Pozos CO LL HC")).toMatchObject({ players: ["Brian Pozos"], chips: ["LL", "CO", "HC"] });
    expect(parsePublishedChecklist("4 Brian Pozos CO PC").rows[0]).toMatchObject({
      players: ["Brian Pozos"],
      chips: ["CO", "PC"],
    });
    expect(parsePublishedChecklist("4 Brian Pozos CO LL HC").rows[0]).toMatchObject({
      players: ["Brian Pozos"],
      chips: ["LL", "CO", "HC"],
    });
  });
});

describe("a staff card's trailing role codes in Last Name / First Name columns", () => {
  it("takes the run off the joined name", () => {
    const out = parsePublishedChecklist(
      "No.\tLast Name\tFirst Name\n1\tKennedy PC\tBrett\n2\tDale HC / TA\tJacoby\n3\tHaworth MP / N\tCaitlin",
    );
    expect(out.rows.map((r) => r.players)).toEqual([["Brett Kennedy"], ["Jacoby Dale"], ["Caitlin Haworth"]]);
    expect(out.rows.map((r) => r.chips)).toEqual([["PC"], ["HC", "TA"], ["MP", "N"]]);
  });
});

describe("a staff card's trailing role codes in a bare name under a heading", () => {
  const run = (text: string, x: number, size = 9.1) => ({ text, x, end: x + text.length * 4.5, size });
  const record = (line: number, items: ReturnType<typeof run>[]) => ({
    line,
    page: 1,
    cells: items.map((i) => i.text),
    xs: items.map((i) => i.x),
    items,
  });

  it("takes the run off each name", () => {
    const out = parsePublishedChecklistCells(
      {
        format: "pdf",
        records: [
          record(1, [run("Last Name", 52.5), run("First Name", 110.7), run("Team", 165.6)]),
          record(2, [run("Trout", 52.5), run("Mike", 110.7), run("Angels", 165.6)]),
          record(3, [run("COACHES", 52.5, 12)]),
          record(4, [run("Brett Kennedy PC", 52.5)]),
          record(5, [run("Jacoby Dale HC / TA", 52.5)]),
          record(6, [run("Brian Pozos CO", 52.5)]),
          record(7, [run("Mets TC CO", 52.5)]),
        ],
      },
      {},
    );
    expect(out.rows.map((r) => r.players)).toEqual([
      ["Mike Trout"],
      ["Brett Kennedy"],
      ["Jacoby Dale"],
      ["Brian Pozos"],
      // A team card with a code keeps its row, as before the run came off.
      ["Mets"],
    ]);
    expect(out.rows.map((r) => r.chips)).toEqual([
      undefined,
      ["PC"],
      ["HC", "TA"],
      ["CO"],
      ["TC", "CO"],
    ]);
  });
});

describe("NEO-915: the tags come from the list passed in, in every place a player is read", () => {
  const starting = nameTagSetOf(STARTING_TAGS);
  const added = nameTagSetOf([...STARTING_TAGS, "TRAINR"]);
  const without = (code: string) => nameTagSetOf(STARTING_TAGS.filter((c) => c !== code));
  const line = (text: string, nameTags: ReadonlySet<string>) =>
    parsePublishedChecklist(text, { nameTags }).rows.map((r) => r.players);
  const run = (text: string, x: number, size = 9.1) => ({ text, x, end: x + text.length * 4.5, size });
  const record = (n: number, items: ReturnType<typeof run>[]) => ({
    line: n,
    page: 1,
    cells: items.map((i) => i.text),
    xs: items.map((i) => i.x),
    items,
  });

  it("a free-text line, and the chip it stores", () => {
    expect(line("1 Pat Smith TRAINR - Dodgers", added)).toEqual([["Pat Smith"]]);
    expect(parsePublishedChecklist("1 Pat Smith TRAINR - Dodgers", { nameTags: added }).rows[0].chips).toEqual([
      "TRAINR",
    ]);
    expect(line("1 Pat Smith TRAINR - Dodgers", starting)).toEqual([["Pat Smith TRAINR"]]);
    expect(line("1 Pat Smith HC - Dodgers", without("HC"))).toEqual([["Pat Smith HC"]]);
    expect(
      parsePublishedChecklist("1 Pat Smith HC - Dodgers", { nameTags: without("HC") }).rows[0].chips,
    ).toBeUndefined();
  });

  it("a delimited Player cell", () => {
    const csv = (cell: string, nameTags: ReadonlySet<string>) =>
      parsePublishedChecklist(`Number,Player,Team\n1,${cell},Dodgers`, { nameTags }).rows[0];
    expect(csv("Pat Smith HC / TRAINR", added)).toMatchObject({ players: ["Pat Smith"], chips: ["HC", "TRAINR"] });
    expect(csv("Pat Smith TRAINR", starting).players).toEqual(["Pat Smith TRAINR"]);
    expect(csv("Pat Smith MGR", starting)).toMatchObject({ players: ["Pat Smith"], manager: true });
    // MGR is a code-table chip: it comes off whatever the Tags list holds.
    expect(csv("Pat Smith MGR", nameTagSetOf([]))).toMatchObject({ players: ["Pat Smith"], manager: true });
  });

  it("Last Name / First Name columns", () => {
    const text = "No.\tLast Name\tFirst Name\n1\tSmith TRAINR\tPat";
    expect(line(text, added)).toEqual([["Pat Smith"]]);
    expect(parsePublishedChecklist(text, { nameTags: added }).rows[0].chips).toEqual(["TRAINR"]);
    expect(line(text, starting)).toEqual([["Pat Smith TRAINR"]]);
  });

  it("a bare name under a heading, and a PDF's cells", () => {
    const records = [
      record(1, [run("Last Name", 52.5), run("First Name", 110.7), run("Team", 165.6)]),
      record(2, [run("Trout", 52.5), run("Mike", 110.7), run("Angels", 165.6)]),
      record(3, [run("COACHES", 52.5, 12)]),
      record(4, [run("Pat Smith TRAINR", 52.5)]),
      record(5, [run("Lena Valenzuela MGR", 52.5)]),
    ];
    const read = (nameTags: ReadonlySet<string>) =>
      parsePublishedChecklistCells({ format: "pdf", records }, { nameTags }).rows;
    expect(read(added).map((r) => r.players)).toEqual([["Mike Trout"], ["Pat Smith"], ["Lena Valenzuela"]]);
    expect(read(added).map((r) => r.chips)).toEqual([undefined, ["TRAINR"], undefined]);
    expect(read(added)[2].manager).toBe(true);
    expect(read(starting).map((r) => r.players)).toEqual([["Mike Trout"], ["Pat Smith TRAINR"], ["Lena Valenzuela"]]);
  });

  it("N is a claim only right after another code, and only while it is on the list", () => {
    const row = (name: string, nameTags: ReadonlySet<string>) =>
      parsePublishedChecklist(`Number,Player,Team\n1,${name},Dodgers`, { nameTags }).rows[0];
    expect(row("Caitlin Haworth MP / N", starting)).toMatchObject({ players: ["Caitlin Haworth"], chips: ["MP", "N"] });
    // A bare "Pat N" keeps its N.
    expect(row("Pat N", starting)).toMatchObject({ players: ["Pat N"] });
    expect(row("Pat N", starting).chips).toBeUndefined();
    // With N off the list the run is left where it was.
    expect(row("Caitlin Haworth MP / N", without("N")).players).toEqual(["Caitlin Haworth MP", "N"]);
  });

  it("MGR with the card-type chips: MGR is the manager claim and CO is a chip", () => {
    const row = parsePublishedChecklist("Number,Player,Team\n1,Lena Valenzuela MGR CO,Dodgers", {
      nameTags: starting,
    }).rows[0];
    expect(row).toMatchObject({ players: ["Lena Valenzuela"], manager: true, chips: ["CO"] });
  });

  it("exactly the cap of claims is read; one more skips the row (NEO-915)", () => {
    const letters = "ABCDEFGHIJKLMNOPQRSTUVWXY".split("");
    const codes = (suffix: string, n: number) => letters.slice(0, n).map((c) => `${c}${suffix}`);
    const read = (inLast: number) => {
      const nameTags = nameTagSetOf([...codes("Y", 24), ...codes("Z", inLast)]);
      const text = [
        "Number,Player,Last Name,First Name",
        `1,Pat Smith ${codes("Y", 24).join(" ")},Jones ${codes("Z", inLast).join(" ")},Al`,
      ].join("\n");
      return parsePublishedChecklist(text, { nameTags });
    };
    const atCap = read(MAX_CLAIMED_CHIPS - 24);
    expect(atCap.skipped).toEqual([]);
    expect(atCap.rows).toHaveLength(1);
    expect(atCap.rows[0].chips).toHaveLength(MAX_CLAIMED_CHIPS);
    const over = read(MAX_CLAIMED_CHIPS - 24 + 1);
    expect(over.rows).toEqual([]);
    expect(over.skipped.map((s) => s.reason)).toEqual([`More than ${MAX_CLAIMED_CHIPS} tags on one card`]);
  });

  it("a row over the cap is skipped, never refused with the upload", () => {
    const letters = "ABCDEFGHIJKLMNOPQRSTUVWXY".split("");
    const codes = (suffix: string) => letters.slice(0, 24).map((c) => `${c}${suffix}`);
    const nameTags = nameTagSetOf([...codes("Y"), ...codes("Z")]);
    const text = [
      "Number,Player,Last Name,First Name",
      `1,Pat Smith ${codes("Y").join(" ")},Jones ${codes("Z").join(" ")},Al`,
      "2,Mike Trout,,",
    ].join("\n");
    const out = parsePublishedChecklist(text, { nameTags });
    expect(codes("Y").length + codes("Z").length).toBeGreaterThan(MAX_CLAIMED_CHIPS);
    expect(out.rows.map((r) => r.players)).toEqual([["Mike Trout"]]);
    expect(out.skipped.map((s) => s.reason)).toEqual([`More than ${MAX_CLAIMED_CHIPS} tags on one card`]);
  });
});
