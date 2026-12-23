// R1, NEO-941: an LLM client signed in with an admin's own API key maps a BuySportsCards-linked set's
// Base and reconciles its BSC inserts and parallels over NeonBinder's remote MCP endpoint
// (`POST <convex site>/mcp`), seeing only opaque handles, never a marketplace id, and the wizard's Map
// Base and Reconcile Inserts screens then show what it saved. In order:
//   1. `set_setup` before anything reads no run and `listsState: "notStarted"`; `set_checklist_import`
//      saves a three-section pasted checklist; `set_fetch` asks BSC's lists, and the fetch settles with
//      one line per BSC insert and parallel.
//   2. Map Base: `set_base_options` offers BSC's set listing ("Topps Now") as an `h_` handle,
//      preselected and not yet current, and the checklist's BASE CARDS preselected. `set_base_map`
//      with that handle alone links it (`current` after; the Base's own BSC line is then fetched); a
//      second call with only the section keys links BASE CARDS on the mapped Base (sections-only is
//      allowed, b7a27599); a handle that is not on the list is refused with its sentence.
//   3. Reconcile Inserts: the dialog opens on BSC's 10 inserts and the checklist's DIAMOND HEROES,
//      all Pending; `set_reconcile_preview` of a PROMOTE_PAIR (BSC "Relics Orange" + DIAMOND HEROES)
//      says one set with one BSC and one checklist link and stores nothing; `set_reconcile_save`
//      stores it, and the options then hold it saved with both links, nothing of it Pending.
//   4. Reconcile Parallels: every Pending BSC parallel carries a `baseCheck` ("Matches the Base"),
//      the ones that don't match the Base are in `setAside` with their reason, and a Keep all
//      previewed over all twelve handles would make only the matching ones (b7a27599).
//   Then the screens: Map Base shows the set listing and BASE CARDS ticked; Reconcile Inserts shows
//   Relics Orange Ready with DIAMOND HEROES on it and BSC's other 9 Pending; Back returns to Map Base; the Set
//   Builder lists the Base with its BSC badge and its Base picker has the set listing and BASE CARDS ticked.
//
// NO MARKETPLACE ID IN ANY ANSWER (plan B4): every answer the client reads is checked as text against
// the ids the fake BSC knows for this set (its set slug and the 22 insert and parallel slugs, read off
// the fake's recorded filters) and against a 32-hex card id.
//
// NOT COVERED HERE: the "This Base is already linked on BuySportsCards…" refusal of a DIFFERENT BSC
// handle. The fake's recordings give every Base exactly one BSC candidate (BSC's base facet lists no
// variant names; the set listing is the only row), so no second handle is ever on the list and a
// handle from elsewhere is refused as not on the list first. convex/setUpBase.test.ts covers it.
//
// R2: each stage is read before it is written (listing not current, BASE CARDS not linked, the
// inserts unsaved, the preview stored nothing), so a tool that answers ok and writes nothing goes red
// at the read after it.
//
// R5: BSC is the fake (NEO-552). The first fetch is BSC rule 2: measured on this worktree's
// deployment 11.4 s and 10.8 s (23 lines: lists plus 22 card lists, 833 cards the largest), so
// ceil(11.4 + 7) = 19 s on that one poll. Map Base's fetch of the Base's own line (872 cards) measured
// 1.5 s and 1.9 s: under 3.5 s, so 7 s. Every other call is one MCP call, 7 s.
//
// DESKTOP ONLY (project-scope.mjs): the endpoint has no screen of its own; the screens read here are
// checked on the phone by the Set Up wizard specs.
//
// SECRET (GUIDE hard rule 7): screenshots and traces off (a local trace records request headers);
// the key is revealed inside `createApiKey`, lives in memory only, and is revoked in the body or the
// finally.
//
// FIXTURE (R7a, SET-REGISTRY.md: "Baseball → 2026 → Topps › Topps Now"): a REAL set, because Map Base
// and Reconcile on BSC need a set that carries BSC's ids (a hand-made set never does). This spec is
// its SOLE WRITER and is FRESH-ONLY: on the same seed a second run fails by name at the set's door
// ("Set up this set" is gone once a run exists): rerun with --fresh. It writes the set's checklist,
// the Base's set-listing link and BASE CARDS, and the insert `Relics Orange`; nothing removes them,
// the next seed is the cleanup. No card is written.
import type { APIRequestContext } from "@playwright/test";
import { test, expect, LAUNCH_GATE } from "../../support/fixtures";
import { createApiKey, revokeApiKey } from "../../support/api-keys";
import { type Json, MCP_BUDGET, mcpClient, mcpSiteUrl } from "../../support/mcp-client";
import { columnOption, drillToSet, setBuilderReady } from "../../support/set-builder";
import { expandReady } from "../../support/set-up-wizard";

test.use({ screenshot: "off", trace: "off" });

const TARGET = { sport: "Baseball", year: "2026", manufacturer: "Topps", set: "Topps Now" } as const;
/** BSC's inserts of 2026 Topps Now, by name (the fake's recorded facets). */
const INSERTS = [
  "Autograph Relics Black",
  "Autograph Relics FoilFractor",
  "Autograph Relics Red",
  "Autographs Black",
  "Autographs FoilFractor",
  "Autographs Red",
  "Relics Black",
  "Relics FoilFractor",
  "Relics Orange",
  "Relics Red",
];
/** The parallels whose 833 cards match the Base; the other seven (1 to 3 cards each) do not. */
const MATCHING = ["Black Foil", "FoilFractor", "Gold Foil", "Orange Foil", "Red Foil"];
const SET_ASIDE = ["Black Chrome", "Collector's Edition", "Gold Chrome", "Green Chrome", "Orange Chrome", "Red Chrome", "SuperFractor"];
/** The ids the fake knows for this set: its slug and every insert and parallel slug. */
const BSC_IDS = [
  "topps-now",
  ...["autograph-relics-black", "autograph-relics-foilfractor", "autograph-relics-red", "autographs-black"],
  ...["autographs-foilfractor", "autographs-red", "relics-black", "relics-foilfractor", "relics-orange", "relics-red"],
  ...["black-chrome", "black-foil", "collectors-edition", "foilfractor", "gold-chrome", "gold-foil", "green-chrome"],
  ...["orange-chrome", "orange-foil", "red-chrome", "red-foil", "superfractor"],
];
const CARD_ID = /[0-9a-f]{32}/;
const HANDLE = /^h_[0-9a-f]{12}$/;
const PAIRED = { bsc: "Relics Orange", section: "DIAMOND HEROES" } as const;
const CHECKLIST_TEXT = [
  "BASE CARDS",
  "1 Gunnar Henderson - No Team",
  // A base-child section no BSC parallel pairs with, so Reconcile Parallels opens its dialog.
  "BASE CARDS SHIMMER",
  "1 Gunnar Henderson - No Team",
  PAIRED.section,
  "DH-1 Colt Keith - No Team",
  "",
].join("\n");

type Line = { side: string; kind: string; status: string; label?: string; rowCount?: number };
type Driver = { listsState: string; asks: number; settledAsk: number; askAgain: boolean; retrying: boolean };
type Setup = { hasRun: boolean; checklistStored: boolean; fetch: { driver: Driver; lines: Line[] } };
type Item = { handle: string; name: string; baseCheck?: { verdict: string; reason: string } };
type BscOption = { handle: string; name: string; preselected: boolean; current: boolean; isSetListing?: boolean };
type BaseOptions = {
  ok: boolean;
  bsc: BscOption[];
  checklist: { sections: Array<{ sectionKey: string; name: string; linked: boolean; preselected: boolean }> };
  preselected: { bsc: string | null; sectionKeys: string[] };
};
type Dialog = {
  sets: Array<{ title: string; saved: boolean; links: { bsc: Item[]; checklist: Item[] } }>;
  pending: { bsc: Item[]; checklist: Item[] };
  setAside?: { bsc: Item[] };
};
type Options = { ok: boolean; kind: string; dialog?: Dialog };
type Preview = { ok: boolean; wrote: boolean; refusals: unknown[]; sets: Array<{ name: string; saved: boolean; links: Json }> };

const names = (items: Item[]) => items.map((i) => i.name).sort();
const sorted = (list: readonly string[]) => [...list].sort();

test(
  "MCP — an admin's API key maps a BuySportsCards-linked set's Base and reconciles its BSC inserts and parallels by handle, with no marketplace id in any answer, and Map Base and Reconcile Inserts show it (NEO-941)",
  { tag: ["@admin"] },
  async ({ page, signIn, playwright, env }) => {
    const keyName = `mbk${env.ATTEMPT_TOKEN}`;
    let keyLive = false;
    let api: APIRequestContext | undefined;
    try {
      await signIn("/set-selector");
      await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });

      // ══ 1. THE SET: the real 2026 Topps Now, brand new (R9: drillToSet syncs its Variant Types) ══
      await drillToSet(page, env, TARGET);
      // Fresh-only: a second run on one seed finds "Continue set up" here instead (rerun with --fresh).
      await expect(page.getByRole("link", { name: "Set up this set", exact: true })).toBeVisible();
      const setId = new URL(page.url()).searchParams.get("set");
      expect(setId, "the set builder's address names the set").toBeTruthy();
      const stepUrl = (step: string) => `/catalog/set-builder/set-up?${new URLSearchParams({ set: setId!, step })}`;

      // ══ 2. THE KEY ══
      await page.goto("/profile/api-keys");
      await expect(page.getByRole("button", { name: "Add new key" })).toBeVisible();
      const key = await createApiKey(page, keyName);
      keyLive = true;
      api = await playwright.request.newContext({ baseURL: await mcpSiteUrl(page) });
      const client = mcpClient(api, key);
      await client.initialize();

      /** Every answer the client reads, checked for a marketplace id (B4). */
      const read = async <T,>(name: string, args: Json): Promise<T> => {
        const answer = await client.call(name, args);
        const text = JSON.stringify(answer);
        for (const id of BSC_IDS) expect(text, `${name} names no BSC id (${id})`).not.toContain(id);
        expect(text, `${name} names no BSC card id`).not.toMatch(CARD_ID);
        return answer as T;
      };
      const setupNow = async () => (await read<{ setup: Setup }>("set_setup", { setId })).setup;
      /** The ask `asks` settled AND every line it wrote fetched: the driver settles on its lists first. */
      const settledAt = async (asks: number, timeout: number) =>
        expect
          .poll(
            async () => {
              const { driver, lines } = (await setupNow()).fetch;
              return { driver, unfetched: lines.filter((l) => l.status !== "ok").map((l) => `${l.label ?? "Base"}: ${l.status}`) };
            },
            { timeout, intervals: [250] },
          )
          .toEqual({ driver: { listsState: "done", asks, settledAsk: asks, askAgain: false, retrying: false }, unfetched: [] });

      // ══ 3. CHECKLIST AND FETCH ══
      // R2: nothing has been asked yet (b7a27599: `notStarted`, not `running`).
      expect(await setupNow()).toMatchObject({
        hasRun: false,
        checklistStored: false,
        fetch: { driver: { listsState: "notStarted", asks: 0, settledAsk: -1 }, lines: [] },
      });
      expect(
        await read("set_checklist_import", { setId, text: CHECKLIST_TEXT, fileName: `mbk${env.ATTEMPT_TOKEN} checklist` }),
      ).toMatchObject({ ok: true, sourceKind: "agentText", sectionCount: 3, rowCount: 3 });
      expect(await read("set_fetch", { setId })).toEqual({ requested: true });
      // R5, BSC rule 2 (measured 11.4 s and 10.8 s, see the top comment): ceil(11.4 + 7) = 19 s.
      await settledAt(0, 19_000);
      const fetched = (await setupNow()).fetch.lines;
      expect(
        fetched.filter((l) => l.label !== undefined).map((l) => `${l.side} ${l.label}`).sort(),
        "one BSC line per insert and parallel",
      ).toEqual(sorted([...INSERTS, ...MATCHING, ...SET_ASIDE]).map((n) => `bsc ${n}`));

      // ══ 4. MAP BASE: the set listing, then BASE CARDS on the mapped Base ══
      const baseOptions = async () => {
        const o = await read<BaseOptions>("set_base_options", { setId });
        expect(o.ok, JSON.stringify(o)).toBe(true);
        return o;
      };
      const before = await baseOptions();
      expect(before.bsc, "BSC's set listing is the one candidate, as a handle").toEqual([
        expect.objectContaining({ name: TARGET.set, isSetListing: true, preselected: true, current: false }),
      ]);
      const listing = before.bsc[0].handle;
      expect(listing).toMatch(HANDLE);
      const baseSection = before.checklist.sections.find((s) => s.name === "BASE CARDS");
      expect(baseSection, "Map Base offers BASE CARDS").toMatchObject({ linked: false, preselected: true });
      expect(before.preselected).toEqual({ sportlots: null, bsc: listing, sectionKeys: [baseSection!.sectionKey] });

      expect(await read("set_base_map", { setId, bsc: listing })).toEqual({ ok: true, wrote: true, mapped: true, fetchStarted: true });
      // R5: the Base's own line, 872 cards, measured 1.5 s and 1.9 s: 7 s.
      await settledAt(1, MCP_BUDGET);
      const mapped = await baseOptions();
      expect(mapped.bsc).toEqual([expect.objectContaining({ handle: listing, current: true })]);
      expect(mapped.checklist.sections.find((s) => s.name === "BASE CARDS"), "the listing alone left BASE CARDS unlinked").toMatchObject({ linked: false });

      // Sections only, on a mapped Base: allowed (b7a27599).
      expect(await read("set_base_map", { setId, sectionKeys: [baseSection!.sectionKey] })).toEqual({
        ok: true,
        wrote: true,
        mapped: true,
        fetchStarted: true,
      });
      await settledAt(2, MCP_BUDGET);
      const linked = await baseOptions();
      expect(linked.checklist.sections.find((s) => s.name === "BASE CARDS")).toMatchObject({ linked: true });
      expect(linked.bsc).toEqual([expect.objectContaining({ handle: listing, current: true })]);
      expect(await read("set_base_map", { setId, bsc: "h_000000000000" })).toEqual({
        ok: false,
        message: "That choice isn't on the list any more. Ask for the Base options again and pick from them.",
      });

      // ══ 5. RECONCILE INSERTS: a BSC insert paired with a checklist section ══
      const reconcile = async (which: "inserts" | "parallels") => {
        const o = await read<Options>("set_reconcile_options", { setId, which });
        expect(o, `${which} opens the dialog`).toMatchObject({ ok: true, kind: "open" });
        return o.dialog!;
      };
      const opened = await reconcile("inserts");
      expect(opened.sets, "no insert saved yet").toEqual([]);
      expect(names(opened.pending.bsc)).toEqual(sorted(INSERTS));
      expect(names(opened.pending.checklist)).toEqual([PAIRED.section]);
      for (const item of [...opened.pending.bsc, ...opened.pending.checklist]) expect(item.handle).toMatch(HANDLE);
      const a = opened.pending.bsc.find((i) => i.name === PAIRED.bsc)!;
      const b = opened.pending.checklist[0];
      const actions = [{ type: "PROMOTE_PAIR", a: { source: "bsc", handle: a.handle }, b: { source: "checklist", handle: b.handle } }];
      expect(await read<Preview>("set_reconcile_preview", { setId, which: "inserts", actions })).toMatchObject({
        ok: true,
        wrote: false,
        refusals: [],
        sets: [{ name: PAIRED.bsc, saved: false, links: { bsc: 1, checklist: 1, sportlots: 0 } }],
      });
      expect((await reconcile("inserts")).sets, "the preview stored nothing").toEqual([]);
      expect(await read("set_reconcile_save", { setId, which: "inserts", actions })).toMatchObject({
        ok: true,
        wrote: true,
        unfinished: false,
        storedCount: 1,
      });
      const stored = await reconcile("inserts");
      expect(stored.sets, "the stored insert carries the BSC insert and the checklist section").toEqual([
        expect.objectContaining({
          title: PAIRED.bsc,
          saved: true,
          links: expect.objectContaining({
            bsc: [expect.objectContaining({ name: PAIRED.bsc })],
            checklist: [expect.objectContaining({ name: PAIRED.section })],
          }),
        }),
      ]);
      expect(names(stored.pending.bsc)).toEqual(sorted(INSERTS.filter((n) => n !== PAIRED.bsc)));
      expect(stored.pending.checklist).toEqual([]);

      // ══ 6. RECONCILE PARALLELS: the Base check, and Keep all leaves the set-aside out ══
      const parallels = await reconcile("parallels");
      expect(names(parallels.pending.bsc)).toEqual(sorted(MATCHING));
      for (const item of parallels.pending.bsc) {
        expect(item.baseCheck, item.name).toEqual({ verdict: "match", reason: "Matches the Base" });
      }
      expect(names(parallels.setAside?.bsc ?? [])).toEqual(sorted(SET_ASIDE));
      for (const item of parallels.setAside!.bsc) {
        expect(item.baseCheck, item.name).toEqual({ verdict: "mismatch", reason: expect.stringMatching(/^Doesn't match the Base — /) });
      }
      expect(names(parallels.pending.checklist)).toEqual(["BASE CARDS SHIMMER"]);
      const keepAll = [
        { type: "PROMOTE_SOLO_MANY", source: "bsc", handles: [...parallels.pending.bsc, ...parallels.setAside!.bsc].map((i) => i.handle) },
      ];
      const kept = await read<Preview>("set_reconcile_preview", { setId, which: "parallels", actions: keepAll });
      expect(kept).toMatchObject({ ok: true, wrote: false, refusals: [] });
      expect(kept.sets.map((s) => s.name).sort(), "Keep all makes only the parallels that match the Base").toEqual(sorted(MATCHING));
      expect((await reconcile("parallels")).sets, "the preview stored nothing").toEqual([]);

      // ══ 7. THE SCREENS ══
      const rail = page.getByRole("navigation", { name: "Set up steps" });
      await page.goto(stepUrl("base"));
      const mapBase = page.getByRole("group", { name: "Map Base", exact: true });
      await expect(mapBase.getByRole("heading", { name: "Map Base", exact: true, level: 2 })).toBeVisible();
      await expect(
        mapBase.getByRole("option", { name: `BSC base candidate: ${TARGET.set} — set listing (BSC)`, exact: true }),
      ).toHaveAttribute("aria-selected", "true");
      await expect(mapBase.getByRole("option", { name: "Checklist base section: BASE CARDS", exact: true })).toHaveAttribute(
        "aria-selected",
        "true",
      );
      await expect(rail.getByRole("link", { name: "Map Base, done", exact: true })).toBeVisible();

      await rail.getByRole("link", { name: "Reconcile inserts, done", exact: true }).click();
      const inserts = page.getByRole("group", { name: "Reconcile Inserts", exact: true });
      await expect(inserts.getByRole("heading", { name: "Reconcile Inserts", exact: true, level: 2 })).toBeVisible();
      await expect(inserts.getByRole("heading", { name: "Ready (1)", level: 3 })).toBeVisible();
      // Pending counts BSC's other 9 and BASE CARDS SHIMMER, a base-child section the inserts' Checklist
      // column keeps behind "Show all" (0 of 1 listed), as the options' empty `pending.checklist` said.
      await expect(inserts.getByRole("heading", { name: `Pending (${INSERTS.length})`, level: 3 })).toBeVisible();
      await expect(inserts.getByRole("heading", { name: `BSC (${INSERTS.length - 1})`, level: 4 })).toBeVisible();
      await expect(inserts.getByRole("heading", { name: "Checklist (0 of 1)", level: 4 })).toBeVisible();
      await expandReady(inserts);
      await expect(inserts.getByRole("textbox", { name: `NeonBinder set name for ${PAIRED.bsc}`, exact: true })).toHaveValue(PAIRED.bsc);
      await expect(
        inserts.getByRole("button", { name: `Remove checklist section ${PAIRED.section} from ${PAIRED.bsc}`, exact: true }),
      ).toBeVisible();
      await expect(inserts.getByRole("button", { name: `BSC ${PAIRED.bsc}`, exact: true })).toHaveCount(0);
      await expect(inserts.getByRole("button", { name: "BSC Relics Red", exact: true })).toBeVisible();

      // Navigation lives in the URL: Back returns to Map Base.
      await page.goBack();
      await expect(mapBase.getByRole("heading", { name: "Map Base", exact: true, level: 2 })).toBeVisible();

      // The Set Builder: the Base carries its BSC badge, and its Base picker (production's Set Builder
      // opens it on every Base with no SportLots link, so on every Base while SportLots is paused) has
      // the set listing and BASE CARDS ticked. Cancel writes nothing.
      await drillToSet(page, env, TARGET);
      await expect(
        page.getByRole("listbox", { name: "Variant Types" }).getByRole("option", { name: "Base BSC", exact: true }),
      ).toBeVisible();
      await columnOption(page, "Variant Types", "Base").click();
      const picker = page.getByRole("dialog", { name: "Select Base Set" });
      await expect(
        picker.getByRole("option", { name: `BSC base candidate: ${TARGET.set} — set listing (BSC)`, exact: true }),
      ).toHaveAttribute("aria-selected", "true");
      await expect(picker.getByRole("option", { name: "Checklist base section: BASE CARDS", exact: true })).toHaveAttribute(
        "aria-selected",
        "true",
      );
      await picker.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect(picker).toBeHidden();
      await expect(page.getByRole("heading", { name: "Attributes for Base (Variant)", level: 3 })).toBeVisible();

      // ══ 8. THE KEY GOES ══
      await page.goto("/profile/api-keys");
      await expect(page.getByRole("button", { name: "Add new key" })).toBeVisible();
      await revokeApiKey(page, keyName);
      keyLive = false;
    } finally {
      await api?.dispose();
      if (keyLive) {
        await page.goto("/profile/api-keys").catch(() => {});
        await revokeApiKey(page, keyName).catch(() => {});
      }
    }
  },
);
