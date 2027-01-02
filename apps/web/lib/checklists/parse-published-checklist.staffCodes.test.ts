/**
 * NEO-871 - a minor-league staff card prints a role code after the name ("Brett
 * Kennedy PC", "Jacoby Dale HC / TA", "Caitlin Haworth MP / N"). The codes
 * (NEO-1109: wherever they stand) come off the name before it is split into
 * people, in every place the
 * parser reads a player: a free-text line, a delimited Player cell, the Last /
 * First Name columns and a bare name under a section heading; team cells are
 * never touched. NEO-915 (Jason, 2026-12-19: "we should store them all"): the
 * codes taken off are the card's claims: MGR is the `manager` claim, the rest
 * are `chips`, after the card-type chips.
 */
import { describe, expect, it } from "vitest";
import { STARTING_TAGS, nameTagSetOf, takeNameTags } from "@/lib/cards/staff-code-tokens";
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
    for (const cell of ["Pat Smith N", "HC Smith", "Pat Smith Mas", "Pat Smith Ga"]) {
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
    const taken = takeNameTags(`Smith${" HC /".repeat(50_000)}`, nameTagSetOf(STARTING_TAGS));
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
  const without = (code: string) => nameTagSetOf(STARTING_TAGS.filter((c) => c.token !== code));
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
    // With N off the list it stays; MP is a tag of its own (NEO-1109).
    expect(row("Caitlin Haworth MP / N", without("N")).players).toEqual(["Caitlin Haworth", "N"]);
  });

  it("a mixed run of card-type chips and other tags comes off whole, each stored once, the chips first (NEO-915)", () => {
    const row = (name: string, nameTags: ReadonlySet<string> = starting) =>
      parsePublishedChecklist(`Number,Player,Team\n1,${name},Dodgers`, { nameTags }).rows[0];
    expect(row("Brian Pozos CO LL HC")).toMatchObject({ players: ["Brian Pozos"], chips: ["LL", "CO", "HC"] });
    expect(row("Pat Smith HC LL")).toMatchObject({ players: ["Pat Smith"], chips: ["LL", "HC"] });
    expect(row("Pat Smith HC / PC LL")).toMatchObject({ players: ["Pat Smith"], chips: ["LL", "HC", "PC"] });
    expect(parsePublishedChecklist("1 Pat Smith CO LL HC - Dodgers", { nameTags: starting }).rows[0]).toMatchObject({
      players: ["Pat Smith"],
      chips: ["LL", "CO", "HC"],
    });
  });

  it("a card-type chip the admin has forgotten stays on the name and claims nothing (NEO-915)", () => {
    const noLl = without("LL");
    const csv = (name: string) =>
      parsePublishedChecklist(`Number,Player,Team\n1,${name},Dodgers`, { nameTags: noLl }).rows[0];
    expect(csv("Pat Smith LL")).toMatchObject({ players: ["Pat Smith LL"] });
    expect(csv("Pat Smith LL").chips).toBeUndefined();
    // The run stops at it: the tag after it still comes off.
    expect(csv("Pat Smith LL HC")).toMatchObject({ players: ["Pat Smith LL"], chips: ["HC"] });
    // The other chips are still read.
    expect(csv("Pat Smith CL")).toMatchObject({ players: ["Pat Smith"], chips: ["CL"] });
  });

  it("team cards read exactly as they did before the card-type chips were tags (NEO-915)", () => {
    const rowOf = (name: string, nameTags: ReadonlySet<string> = starting) =>
      parsePublishedChecklist(`Number,Player,Team\n1,${name},Dodgers`, { nameTags }).rows[0];
    expect(rowOf("Mets TC")).toMatchObject({ players: [], cardName: "Mets", chips: ["TC"] });
    expect(rowOf("Team Leaders LL")).toMatchObject({ players: [], cardName: "Team Leaders", chips: ["LL"] });
    expect(rowOf("Checklist 1-132 CL")).toMatchObject({ players: [], cardName: "Checklist 1-132", chips: ["CL"] });
    // A tag after the chip joins the claims; the card is still a team card.
    expect(rowOf("Mets TC HC")).toMatchObject({ players: [], cardName: "Mets", chips: ["TC", "HC"] });
    // The same on a free line, and in the first/last name columns.
    expect(parsePublishedChecklist("9 Mets TC", { nameTags: starting }).rows[0]).toMatchObject({
      players: [],
      cardName: "Mets",
      chips: ["TC"],
    });
    expect(
      parsePublishedChecklist("No.\tLast Name\tFirst Name\n1\tTC\tMets", { nameTags: starting }).rows[0],
    ).toMatchObject({ players: [], cardName: "Mets", chips: ["TC"] });
    // "Mets" is a name when TC is not on the list at all: the chip stays beside it.
    expect(rowOf("Mets TC", without("TC"))).toMatchObject({ players: [] , cardName: "Mets TC" });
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

describe("NEO-1109: every standalone tag is read, wherever it stands", () => {
  const line = (text: string) => parsePublishedChecklist(text).rows[0];
  const cell = (name: string) =>
    parsePublishedChecklist(`Number,Player,Team\n1,${name},Dodgers`).rows[0];

  it("keeps the words that are not on the Tags list, and stores the tags", () => {
    const row = cell("Fernando Tatis Jr. / Manny Machado WC SP VAR");
    expect(row.players).toEqual(["Fernando Tatis Jr.", "Manny Machado WC"]);
    expect(row.chips).toEqual(["SP", "VAR"]);
  });

  it.each(["CM Punk", "AS Roma", "CM Punk Jr."])("a tag word that starts a name stays: %j", (name) => {
    for (const row of [cell(name), line(`1 ${name} - Dodgers`)]) {
      expect(row.players).toEqual([name]);
      expect(row.chips).toBeUndefined();
    }
  });

  it.each([
    ["AS Aaron Judge", "Aaron Judge", "AS"],
    ["LL Batting Leaders", "Batting Leaders", "LL"],
  ])("a leading tag the name does not need comes off: %j", (raw, name, chip) => {
    for (const row of [cell(raw), line(`1 ${raw} - Dodgers`)]) {
      expect(row.players).toEqual([name]);
      expect(row.chips).toEqual([chip]);
    }
  });

  it.each(["CM Punk PR847", "CM Punk PR 25,812", "CM Punk (PR847)", "CM Punk HOF", "CM Punk SP"])(
    "a print run or a marker after it does not make the name's first word a tag: %j",
    (raw) => {
      for (const row of [cell(`"${raw}"`), line(`1 ${raw} - Dodgers`)]) {
        expect(row.players).toEqual(["CM Punk"]);
        expect(row.chips ?? []).not.toContain("CM");
      }
    },
  );

  it("and in Last / First columns", () => {
    const row = parsePublishedChecklist("Number,First Name,Last Name,Team\n1,CM,Punk PR847,Dodgers").rows[0];
    expect(row.players).toEqual(["CM Punk"]);
    expect(row.chips).toBeUndefined();
  });

  it("and after a delimiter", () => {
    expect(cell("John Cena / CM Punk").players).toEqual(["John Cena", "CM Punk"]);
    expect(line("1 John Cena / CM Punk").players).toEqual(["John Cena", "CM Punk"]);
  });

  it("an RC is the rookie claim and an MGR the manager one, never chips", () => {
    const row = cell("Pete Rose RC MGR ERR");
    expect(row).toMatchObject({ players: ["Pete Rose"], rookie: true, manager: true, chips: ["ERR"] });
  });

  it("reads a print run beside a code", () => {
    expect(cell('"Mike Trout PR847, ERR"')).toMatchObject({
      players: ["Mike Trout"],
      unnumberedPrintRun: 847,
      chips: ["ERR"],
    });
  });

  it("a piece that is only tags is never a player or a team", () => {
    expect(line("1 Mike Trout - Angels - ERR")).toMatchObject({
      players: ["Mike Trout"],
      teams: ["Angels"],
      chips: ["ERR"],
    });
  });
});

describe("NEO-1109: a staff code standing where a team does is the team", () => {
  it.each(["BC", "SC", "GA", "AT"])("\"10 John Doe - %s\" and after a comma", (team) => {
    for (const text of [`10 John Doe - ${team}`, `10 John Doe, ${team}`]) {
      const row = parsePublishedChecklist(text).rows[0];
      expect(row, text).toMatchObject({ players: ["John Doe"], teams: [team] });
      expect(row.chips, text).toBeUndefined();
    }
  });

  it.each([
    ["10 John Doe, ERR", ["ERR"]],
    ["10 John Doe, SP, VAR", ["SP", "VAR"]],
    ["10 John Doe - LL", ["LL"]],
  ])("%j still sets the piece aside", (text, chips) => {
    const row = parsePublishedChecklist(text).rows[0];
    expect(row).toMatchObject({ players: ["John Doe"], teams: [], chips });
  });
});

describe("NEO-1109: \"1st\", all capitals and the cap", () => {
  const cellRow = (name: string) => parsePublishedChecklist(`Number,Player\n1,"${name}"`).rows[0];

  it("still claims and drops \"1st\" in a name, as a checklist always has", () => {
    for (const row of [cellRow("Aaron Judge 1st"), parsePublishedChecklist("1 Aaron Judge 1st - Yankees").rows[0]]) {
      expect(row.players).toEqual(["Aaron Judge"]);
      expect(row.chips).toEqual(["1ST"]);
    }
  });

  it.each(["AARON JUDGE AS CAPTAIN", "AARON JUDGE AS CAPTAIN (Photo Variation)", "AARON JUDGE AS CAPTAIN 1st"])(
    "%j keeps its word and claims no AS",
    (name) => {
      const row = cellRow(name);
      expect(row.players).toEqual(["AARON JUDGE AS CAPTAIN"]);
      expect(row.chips ?? []).not.toContain("AS");
    },
  );

  it("a name with more tags than a name holds claims none", () => {
    const tags = "ABCDEFGHIJKLMNOPQRSTUVWXY".split("").map((c) => `${c}Z`);
    const row = parsePublishedChecklist(`1 Pat Smith ${tags.join(" ")}`, { nameTags: nameTagSetOf(tags) }).rows[0];
    expect(tags).toHaveLength(25);
    expect(row.players).toEqual([`Pat Smith ${tags.join(" ")}`]);
    expect(row.chips).toBeUndefined();
  });
});
