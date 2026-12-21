/**
 * NEO-914 — one row per signer. Some publishers list each signer of a dual
 * autograph on a row of its own under the same card number. When EVERY number
 * in a section is on two or more rows naming different players, the rows of a
 * number are one multi-player card; if only some numbers repeat, the section
 * reads as it always did (`combineRowPerSigner`).
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { PUBLISHED_CHECKLIST_MAX_ROWS, type PublishedChecklistRow } from "./parse-published-checklist";
import { readChecklistFile } from "./read-checklist-file";
import {
  parseChecklistInput,
  parsePublishedChecklist,
  parsePublishedChecklistCells,
} from "@/lib/testing/checklist-parse-starting-tags";

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURES = join(HERE, "../../playwright/fixtures/checklists");

const HEADER = "Card Set,Card #,Player,Team";
const csv = (...lines: string[]) => parsePublishedChecklist([HEADER, ...lines].join("\n"));
const pick = (rows: readonly PublishedChecklistRow[]) =>
  rows.map((r) => [r.subset, r.number, r.players.join(" + ")]);

describe("one row per signer: a section whose every number repeats", () => {
  it("combines the rows of a number into one multi-player card, first row's place", () => {
    const out = csv(
      "Duals,DA-1,Ray Lewis,Baltimore Ravens",
      "Duals,DA-1,James Harrison,Pittsburgh Steelers",
      "Duals,DA-2,Barry Sanders,Detroit Lions",
      "Duals,DA-2,Billy Sims,Detroit Lions",
    );
    expect(out.rows).toEqual([
      { number: "DA-1", players: ["Ray Lewis", "James Harrison"], teams: ["Baltimore Ravens", "Pittsburgh Steelers"], subset: "Duals" },
      { number: "DA-2", players: ["Barry Sanders", "Billy Sims"], teams: ["Detroit Lions"], subset: "Duals" },
    ]);
    expect(out.skipped).toEqual([]);
  });

  it("keeps the tags taken off each signer's name on the combined card (NEO-915)", () => {
    const out = csv(
      "Duals,DA-1,Brett Kennedy PC,Royals",
      "Duals,DA-1,Jacoby Dale HC / TA,Royals",
      "Duals,DA-2,Pat Smith MGR,Cubs",
      "Duals,DA-2,Sam Jones,Cubs",
    );
    expect(out.rows.map((r) => [r.players, r.chips, r.manager])).toEqual([
      [["Brett Kennedy", "Jacoby Dale"], ["PC", "HC", "TA"], undefined],
      [["Pat Smith", "Sam Jones"], undefined, true],
    ]);
  });

  it("reads exactly what the single 'A / B' row reads", () => {
    const split = csv("Duals,1,Ray Lewis,Ravens", "Duals,1,James Harrison,Steelers", "Duals,2,A Guy,Lions", "Duals,2,B Guy,Lions");
    const single = csv("Duals,1,Ray Lewis / James Harrison,Ravens / Steelers", "Duals,2,A Guy / B Guy,Lions");
    expect(split.rows).toEqual(single.rows);
  });

  it("combines three signers", () => {
    const out = csv("Trios,1,A One,X", "Trios,1,B Two,Y", "Trios,1,C Three,X", "Trios,2,D Four,Z", "Trios,2,E Five,Z");
    expect(out.rows.map((r) => r.players)).toEqual([["A One", "B Two", "C Three"], ["D Four", "E Five"]]);
    expect(out.rows[0].teams).toEqual(["X", "Y"]);
  });

  it("merges rookie, prospect and chips like the single row, in vocabulary order", () => {
    const split = csv(
      "Duals,1,Gunnar Henderson,Baltimore Orioles",
      "Duals,1,Jackson Holliday RC,Prospect (Frisco)",
      "Duals,2,A Guy,Reds",
      "Duals,2,B Guy LL,Reds",
      "Duals,2,C Guy AS,Reds",
    );
    const single = csv(
      "Duals,1,Gunnar Henderson / Jackson Holliday RC,Baltimore Orioles / Prospect (Frisco)",
      "Duals,2,A Guy / B Guy LL / C Guy AS,Reds",
    );
    expect(split.rows[0]).toMatchObject({
      rookie: true,
      prospect: true,
      prospectClaimedTeams: ["Frisco"],
      teams: ["Baltimore Orioles", "Frisco"],
    });
    expect(split.rows[1].chips).toEqual(["LL", "AS"]);
    expect(split.rows).toEqual(single.rows);
  });

  it("is a manager card when any of its rows is tagged MANAGER (bilingual layout)", () => {
    const line = (at: number, number: string, name: string, tag?: string) => ({
      line: at,
      page: 1,
      cells: [number, "稲川 ⻯汰", "福岡ソフトバンクホークス", number, name, "Fukuoka Hawks", ...(tag ? [tag] : [])],
      xs: [72, 100, 200, 360, 400, 500, ...(tag ? [600] : [])],
    });
    const records = [
      line(1, "1", "Ryuta Inagawa"),
      line(2, "1", "Hiroki Kokubo", "MANAGER"),
      line(3, "2", "Yuki Yanagita"),
      line(4, "2", "Kensuke Kondoh"),
    ];
    const out = parsePublishedChecklistCells({ format: "pdf", records }, { setYear: "2026" });
    expect(out.rows.map((r) => [r.players.join(" + "), r.manager])).toEqual([
      ["Ryuta Inagawa + Hiroki Kokubo", true],
      ["Yuki Yanagita + Kensuke Kondoh", undefined],
    ]);
  });

  it("an all-prospect combined row names no mixed claim, as a single row does", () => {
    const split = csv("D,1,A Guy,Prospect (Frisco)", "D,1,B Guy,Prospect (Tulsa)", "D,2,C Guy,Prospect (Reno)", "D,2,E Guy,Prospect (Reno)");
    expect(split.rows[0]).toEqual({
      number: "1",
      players: ["A Guy", "B Guy"],
      teams: ["Frisco", "Tulsa"],
      prospect: true,
      subset: "D",
    });
    expect(split.rows[1].teams).toEqual(["Reno"]);
  });

  it("combines in each section on its own and leaves a section that fails alone", () => {
    const out = csv(
      "Duals,1,A One,X",
      "Duals,1,B Two,X",
      "Duals,2,C Three,X",
      "Duals,2,D Four,X",
      "Singles,1,E Five,X",
      "Singles,2,F Six,X",
    );
    expect(pick(out.rows)).toEqual([
      ["Duals", "1", "A One + B Two"],
      ["Duals", "2", "C Three + D Four"],
      ["Singles", "1", "E Five"],
      ["Singles", "2", "F Six"],
    ]);
  });

  it("has no section column: rows with no subset are one section", () => {
    const out = parsePublishedChecklist("Number,Player,Team\n1,A One,X\n1,B Two,X\n2,C Three,X\n2,D Four,X");
    expect(out.rows.map((r) => r.players)).toEqual([["A One", "B Two"], ["C Three", "D Four"]]);
    expect(out.rows[0].subset).toBeUndefined();
  });

  it("reads the same through the cells (xlsx) path", () => {
    const records = [
      { line: 1, cells: ["Card Set", "Card #", "Athlete", "Team"] },
      { line: 2, cells: ["Duals", "1", "A One", "X"] },
      { line: 3, cells: ["Duals", "1", "B Two", "Y"] },
      { line: 4, cells: ["Duals", "2", "C Three", "X"] },
      { line: 5, cells: ["Duals", "2", "D Four", "X"] },
    ];
    const out = parsePublishedChecklistCells({ format: "xlsx", records });
    expect(out.rows).toEqual([
      { number: "1", players: ["A One", "B Two"], teams: ["X", "Y"], subset: "Duals" },
      { number: "2", players: ["C Three", "D Four"], teams: ["X"], subset: "Duals" },
    ]);
  });

  it("combines in a PDF's cells too", () => {
    const records = [
      { line: 1, cells: ["Card #", "Player", "Team"], xs: [53, 120, 300], page: 1 },
      { line: 2, cells: ["1", "A One", "X"], xs: [53, 120, 300], page: 1 },
      { line: 3, cells: ["1", "B Two", "X"], xs: [53, 120, 300], page: 1 },
      { line: 4, cells: ["2", "C Three", "X"], xs: [53, 120, 300], page: 1 },
      { line: 5, cells: ["2", "D Four", "X"], xs: [53, 120, 300], page: 1 },
    ];
    const out = parsePublishedChecklistCells({ format: "pdf", records });
    expect(out.rows.map((r) => r.players)).toEqual([["A One", "B Two"], ["C Three", "D Four"]]);
  });

  it("combines before the leaf cap, so the cap counts cards", () => {
    const lines: string[] = [];
    for (let n = 1; n <= PUBLISHED_CHECKLIST_MAX_ROWS; n++) {
      lines.push(`D,${n},Player A${n},X`, `D,${n},Player B${n},X`);
    }
    const out = csv(...lines);
    expect(out.rows).toHaveLength(PUBLISHED_CHECKLIST_MAX_ROWS);
    expect(out.skipped).toEqual([]);
  });

  it("leaves a skipped line's line number alone", () => {
    const out = csv(
      "Duals,1,A One,X",
      "Duals,1,B Two,X",
      ",,,",
      "Duals,2,C Three,X",
      "Duals,2,D Four,X",
      "Duals,,Nobody,X",
    );
    expect(out.rows.map((r) => r.players)).toEqual([["A One", "B Two"], ["C Three", "D Four"]]);
    expect(out.skipped.map((s) => [s.line, s.reason])).toEqual([
      [4, "No card number"],
      [7, "No card number"],
    ]);
  });
});

describe("one row per signer: sections left as they read", () => {
  const unchanged = (lines: string[], rowCount = lines.length) => {
    const out = csv(...lines);
    // Combining only ever lowers the row count.
    expect(out.rows).toHaveLength(rowCount);
  };

  it("only some numbers repeat", () => {
    unchanged(["D,1,A One,X", "D,1,B Two,X", "D,2,C Three,X"]);
  });

  it("only one number in the section", () => {
    unchanged(["D,1,A One,X", "D,1,B Two,X"]);
  });

  it("a number's rows are not together (two lists, each numbered 1-10, back to back)", () => {
    const lines: string[] = [];
    for (const list of ["A", "B"]) {
      for (let n = 1; n <= 10; n++) lines.push(`D,${n},${list} Player${n},X`);
    }
    unchanged(lines);
    // Or interleaved: 1, 2, 1, 2.
    unchanged(["D,1,A One,X", "D,2,B Two,X", "D,1,C Three,X", "D,2,E Five,X"]);
    // Or a number returning after another's pair.
    unchanged(["D,1,A One,X", "D,1,B Two,X", "D,2,C Three,X", "D,2,E Five,X", "D,1,F Six,X"], 5);
  });

  it("a row is NNO", () => {
    unchanged(["D,1,A One,X", "D,1,B Two,X", "D,NNO,C Three,X", "D,NNO,E Five,X"]);
  });

  it("a row names no player or two players", () => {
    unchanged(["D,1,A One,X", "D,1,B Two / C Three,X", "D,2,E Five,X", "D,2,F Six,X"]);
    unchanged(["D,1,A One,X", "D,1,Team Card,X", "D,2,E Five,X", "D,2,F Six,X"]);
  });

  it("the players under a number are the same player (folded)", () => {
    unchanged(["D,1,José Ramírez,X", "D,1,Jose Ramirez,X", "D,2,E Five,X", "D,2,F Six,X"]);
    unchanged(["D,1,Same Name,X", "D,1,Same Name,Y", "D,2,E Five,X", "D,2,F Six,X"]);
    // The same name in the other order.
    unchanged(["D,1,Aaron Judge,X", "D,1,Judge Aaron,X", "D,2,E Five,X", "D,2,F Six,X"]);
  });

  it("a father and son are different players", () => {
    const out = csv("D,1,Ken Griffey Sr.,X", "D,1,Ken Griffey Jr.,X", "D,2,E Five,X", "D,2,F Six,X");
    expect(out.rows[0].players).toEqual(["Ken Griffey Sr.", "Ken Griffey Jr."]);
  });

  it("a row has a variation name or a No Team claim", () => {
    unchanged(["D,1,A One (Photo Variation),X", "D,1,B Two,X", "D,2,E Five,X", "D,2,F Six,X"]);
    unchanged(["D,1,A One,No Team", "D,1,B Two,X", "D,2,E Five,X", "D,2,F Six,X"]);
  });

  it("rows sharing a number carry conflicting print runs", () => {
    unchanged(["D,1,A One PR100,X", "D,1,B Two PR200,X", "D,2,E Five,X", "D,2,F Six,X"]);
  });

  it("agreeing print runs combine", () => {
    const out = csv("D,1,A One PR100,X", "D,1,B Two PR100,X", "D,2,E Five,X", "D,2,F Six,X");
    expect(out.rows[0]).toMatchObject({ players: ["A One", "B Two"], unnumberedPrintRun: 100 });
  });

  it("serial print runs (foil × colour layout): agreeing ones combine, a clash leaves that section alone", () => {
    const head = "Set,Subset,Name,Checklist,Foil,RWB,Silver,Gold,MEM,BASE";
    const row = (name: string, number: string, silver: number) => `S,Duals,${name},${number},Prismatic,,${silver},1,No,Auto`;
    const out = parsePublishedChecklist(
      [head, row("A One", "D-1", 5), row("B Two", "D-1", 9), row("C Three", "D-2", 5), row("D Four", "D-2", 5)].join("\n"),
      { mode: "set" },
    );
    const inSection = (name: string) =>
      out.rows.filter((r) => r.subset === name).map((r) => [r.number, r.players.join(" + "), r.printRun]);
    expect(inSection("Duals Prismatic Gold")).toEqual([["D-1", "A One + B Two", 1], ["D-2", "C Three + D Four", 1]]);
    expect(inSection("Duals Prismatic Silver")).toEqual([
      ["D-1", "A One", 5],
      ["D-1", "B Two", 9],
      ["D-2", "C Three", 5],
      ["D-2", "D Four", 5],
    ]);
  });

  it("a combined row would break a limit: the whole section stays", () => {
    // Twelve different teams on one number is over MAX_CARD_TEAMS once combined.
    const lines: string[] = [];
    for (let k = 0; k < 12; k++) lines.push(`D,1,Player ${String.fromCharCode(65 + k)}${k},Team ${k}`);
    lines.push("D,2,E Five,X", "D,2,F Six,Y");
    unchanged(lines);
  });
});

describe("one row per signer: Pro Set Metal Football (the publisher's file)", () => {
  async function read(mode: "leaf" | "set") {
    const bytes = readFileSync(join(FIXTURES, "2026-pro-set-metal-football.xlsx"));
    const read = await readChecklistFile({
      name: "2026-pro-set-metal-football.xlsx",
      size: bytes.length,
      arrayBuffer: async () =>
        bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
    });
    if (!read.ok) throw new Error("not read");
    return parseChecklistInput(read.input, { setYear: "2026", mode });
  }

  it("reads each dual as one two-player card", async () => {
    const out = await read("leaf");
    expect(out.rows).toHaveLength(26_423);
    expect(out.skipped).toEqual([]);
    expect(out.rows.filter((r) => r.players.length === 2)).toHaveLength(292);
    expect(out.rows.filter((r) => r.players.length > 2)).toHaveLength(0);
    const dual = out.rows.find((r) => r.number === "DA-20" && r.subset === "Dual Auto Crystal Blue");
    expect(dual?.players).toEqual(["Ray Lewis", "James Harrison"]);
  });

  it("leaves a section where only some numbers repeat as two rows", async () => {
    const out = await read("leaf");
    const rows = out.rows.filter((r) => r.number === "GA-BS1" && r.subset === "Pro Set Pure Greatness Auto Gold");
    expect(rows.map((r) => r.players)).toEqual([["Barry Sanders"], ["Billy Sims"]]);
  });

  it("reads the same in set mode", async () => {
    const out = await read("set");
    expect(out.rows.filter((r) => r.players.length === 2)).toHaveLength(292);
  });
}, 30_000);
