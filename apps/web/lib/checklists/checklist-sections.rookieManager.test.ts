/**
 * NEO-715 — a row's rookie and manager flags survive `checklistSections`, the
 * mapper the upload batches are built from. Its own file: the corpus test
 * records every input `checklist-sections.test.ts` feeds the parser, so a test
 * added there would change that pinned corpus.
 */
import { describe, expect, it } from "vitest";
import { checklistSections } from "./checklist-sections";
import type { PublishedChecklistRow } from "./parse-published-checklist";

const parseOf = (rows: PublishedChecklistRow[]) => ({ rows, skipped: [], format: "pdf" as const });

describe("checklistSections carries NEO-715 row flags", () => {
  it("keeps a row's rookie and manager flags, and a plain row carries neither key", () => {
    const out = checklistSections(
      parseOf([
        { number: "1", players: ["A"], teams: [], subset: "Base", rookie: true },
        { number: "2", players: ["B"], teams: [], subset: "Base", manager: true },
        { number: "3", players: ["C"], teams: [], subset: "Base" },
      ]),
    );
    const [a, b, c] = out.sections[0].rows;
    expect(a.rookie).toBe(true);
    expect(a).not.toHaveProperty("manager");
    expect(b.manager).toBe(true);
    expect(b).not.toHaveProperty("rookie");
    expect(c).not.toHaveProperty("rookie");
    expect(c).not.toHaveProperty("manager");
  });
});
