/**
 * NEO-941 (P2-B2) — the Base picker and the MCP's `setUpBase.options` pre-pick the same rows.
 *
 * The server lists and pre-picks through `convex/lib/baseSetPicks.ts` (the picker's own effects, as
 * pure functions) and `preselectedChecklistKeys`. This renders the real dialog on the same data and
 * asks it which rows it has chosen when it opens; the two must agree on every case, so a change to
 * either side that is not made to the other fails here.
 */
import { render, screen } from "@testing-library/react";
import React from "react";
import { describe, expect, it, vi } from "vitest";
import BaseSetPicker from "./BaseSetPicker";
import { preselectedChecklistKeys, type BaseChecklistSection } from "../../convex/lib/baseSetScore";
import {
  bscCandidatesOf,
  preselectedBsc,
  preselectedSportLots,
  scoredSportLotsOf,
} from "../../convex/lib/baseSetPicks";

type Item = { value: string; platformValue: string };
type Case = {
  name: string;
  setName: string;
  manufacturer: string;
  sl: Item[];
  bsc: Item[];
  setListing?: Item;
  checklist?: { sections: BaseChecklistSection[]; linkedKeys: string[] };
};

const SET = "Topps Chrome";
const MFR = "Topps";

const CASES: Case[] = [
  {
    name: "one exact SportLots row, one exact BSC row, a set listing beside it",
    setName: SET,
    manufacturer: MFR,
    sl: [
      { value: "Base", platformValue: "sl-base" },
      { value: SET, platformValue: "sl-exact" },
      { value: "Topps", platformValue: "sl-mfr" },
    ],
    bsc: [
      { value: "Topps Chrome Base Set", platformValue: "bsc-base-set" },
      { value: SET, platformValue: "bsc-exact" },
    ],
    setListing: { value: SET, platformValue: "bsc-set-slug" },
  },
  {
    name: "two SportLots twins both exact: neither is pre-picked",
    setName: SET,
    manufacturer: MFR,
    sl: [
      { value: SET, platformValue: "sl-a" },
      { value: SET, platformValue: "sl-b" },
    ],
    bsc: [],
  },
  {
    name: "the set listing is the only BSC candidate: it is pre-picked",
    setName: SET,
    manufacturer: MFR,
    sl: [{ value: "Something Else", platformValue: "sl-x" }],
    bsc: [],
    setListing: { value: SET, platformValue: "bsc-set-slug" },
  },
  {
    name: "BSC rows that are not exact, with a set listing: nothing is pre-picked on BSC",
    setName: SET,
    manufacturer: MFR,
    sl: [{ value: "Base Set", platformValue: "sl-generic" }],
    bsc: [
      { value: "Topps Chrome Base", platformValue: "bsc-1" },
      { value: "Chrome", platformValue: "bsc-2" },
    ],
    setListing: { value: SET, platformValue: "bsc-set-slug" },
  },
  {
    name: "the prefix-stripped name is a sole exact match",
    setName: SET,
    manufacturer: MFR,
    sl: [
      { value: "Chrome", platformValue: "sl-stripped" },
      { value: "Base", platformValue: "sl-generic" },
    ],
    bsc: [],
  },
  {
    name: "an exact and a prefix-stripped row both clear the bar: neither is the match",
    setName: SET,
    manufacturer: MFR,
    sl: [
      { value: SET, platformValue: "sl-exact" },
      { value: "Chrome", platformValue: "sl-stripped" },
    ],
    bsc: [],
  },
  {
    name: "a checklist with one base section and its subset: both ticked",
    setName: SET,
    manufacturer: MFR,
    sl: [],
    bsc: [{ value: "Anything", platformValue: "bsc-1" }],
    checklist: {
      sections: [
        { sectionKey: "k1", name: "Base", kind: "base" },
        { sectionKey: "k2", name: "Base Rated Prospects", kind: "base-subset" },
        { sectionKey: "k3", name: "Base Red", kind: "base-child" },
        { sectionKey: "k4", name: "Rookies", kind: "other" },
      ],
      linkedKeys: [],
    },
  },
  {
    name: "a checklist where two sections read as base: none ticked",
    setName: SET,
    manufacturer: MFR,
    sl: [],
    bsc: [{ value: "Anything", platformValue: "bsc-1" }],
    checklist: {
      sections: [
        { sectionKey: "k1", name: "Base", kind: "base" },
        { sectionKey: "k2", name: "Base Cards", kind: "base" },
      ],
      linkedKeys: [],
    },
  },
  {
    name: "a checklist the Base already links: those sections stay ticked",
    setName: SET,
    manufacturer: MFR,
    sl: [],
    bsc: [{ value: "Anything", platformValue: "bsc-1" }],
    checklist: {
      sections: [
        { sectionKey: "k1", name: "Base", kind: "base" },
        { sectionKey: "k4", name: "Rookies", kind: "other" },
      ],
      linkedKeys: ["k4"],
    },
  },
];

function pickedByDialog(c: Case): string[] {
  render(
    <BaseSetPicker
      isOpen
      onClose={vi.fn()}
      onConfirm={vi.fn().mockResolvedValue(undefined)}
      slOptions={c.sl}
      bscOptions={c.bsc}
      setListing={c.setListing}
      checklist={c.checklist}
      setName={c.setName}
      manufacturer={c.manufacturer}
      loading={false}
    />,
  );
  return screen
    .getAllByRole("option")
    .filter((el) => el.getAttribute("aria-selected") === "true")
    .map((el) => el.getAttribute("aria-label") ?? "")
    .sort();
}

/** What the server pre-picks, named the way the dialog names the same rows. */
function pickedByServer(c: Case): string[] {
  const sl = preselectedSportLots(scoredSportLotsOf(c.sl, c.setName, c.manufacturer, false));
  const bscCandidates = bscCandidatesOf(c.bsc, c.setListing, c.setName, c.manufacturer, false);
  const bsc = preselectedBsc(bscCandidates);
  const keys = c.checklist ? preselectedChecklistKeys(c.checklist.sections, c.checklist.linkedKeys) : [];
  return [
    ...(sl ? [`SportLots base candidate: ${sl.value}`] : []),
    ...(bsc ? [`BSC base candidate: ${bsc.isSetListing ? `${c.setName} — set listing (BSC)` : bsc.item.value}`] : []),
    ...keys.map((k) => `Checklist base section: ${c.checklist?.sections.find((s) => s.sectionKey === k)?.name}`),
  ].sort();
}

describe("the Base picker's pre-picks equal the server's", () => {
  it.each(CASES)("$name", (c) => {
    const server = pickedByServer(c);
    const dialog = pickedByDialog(c);
    expect(dialog).toEqual(server);
  });
});
