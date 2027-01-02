/**
 * NEO-941 — the Reconcile dialog's opening state and the items it hands back on
 * Save, moved out of `components/SetSelector/ReconciliationModal.tsx`
 * unchanged. The dialog calls both; so can the server. Pure: no React.
 */
import {
  SOURCE_KEYS,
  bySource,
  isMarketplaceSource,
  linksOf,
  defaultTitleOf,
  reconcileSources,
  type BySource,
  type MarketplaceSourceKey,
  type PlatformItem,
  type ReadySet,
  type ReconciliationState,
  type SourceDescriptor,
  type SourceKey,
  type SourcedItem,
} from "./reconciliationSources";
import { heldIdSets, type HeldRow } from "./heldElsewhere";
import type { ClashExistingRow } from "./readyTitleClashes";
import type {
  MatchedPair,
  Placement,
  ReconcileChecklist,
  ReconcileExistingRow,
  ReconciledResult,
  SlCandidateGroup,
  InsertPlacementOptions,
} from "./reconcileTypes";

/** What `seedReconciliation` reads of the dialog's props. */
export type SeedReconciliationProps = {
  initialData: {
    autoMatched: MatchedPair[];
    unmatchedBsc: PlatformItem[];
    unmatchedSl: PlatformItem[];
    slCandidates?: SlCandidateGroup[];
  };
  existingRows?: ReconcileExistingRow[];
  checklist?: ReconcileChecklist;
  heldElsewhere?: { rows: HeldRow[] };
  heldInBrand?: { rows: HeldRow[] };
  usedSlPlatformValues?: string[];
  usedBscPlatformValues?: string[];
};

/** What the dialog restores from, and what Save later diffs against. */
export type ReconciliationSeed = {
  state: ReconciliationState;
  savedSiblings: ClashExistingRow[];
  savedChecklistKeys: Map<string, string[]>;
};

/**
 * Build the initial state once from a snapshot of initialData + existingRows.
 *
 * Previously-saved rows come back as Ready sets with ALL of their mappings
 * restored. The old code kept only the first id per side (`firstBsc`), which
 * silently dropped operator-attached extras every time the modal reopened —
 * invisible, because the row still looked plausible with one id.
 *
 * NEO-325: the same pass records every saved row under the parent — the
 * ones seeded into Ready and the ones that were not — so Save can refuse a
 * title that would sit beside one of them (`readyTitleClashes`).
 */
export function seedReconciliation(props: SeedReconciliationProps): ReconciliationSeed {
  const {
    initialData,
    existingRows = [],
    checklist,
    heldElsewhere,
    heldInBrand,
    usedSlPlatformValues = [],
    usedBscPlatformValues = [],
  } = props;
  // Ids rows elsewhere in the set already hold, per marketplace.
  const usedBySource: BySource<ReadonlySet<string>> = {
    bsc: new Set(usedBscPlatformValues),
    sportlots: new Set(usedSlPlatformValues),
    checklist: new Set<string>(),
  };
  const ready: ReadySet[] = [];
  const savedSiblings: ClashExistingRow[] = [];
  const used = bySource(() => new Set<string>());
  let seq = 0;

  // What the fetch handed over, per source, before any matching. A
  // checklist's items are its sections: key as the id, name as printed.
  const unmatched: BySource<PlatformItem[]> = {
    bsc: initialData.unmatchedBsc,
    sportlots: initialData.unmatchedSl,
    checklist: (checklist?.sections ?? []).map((section) => ({
      value: section.name,
      platformValue: section.sectionKey,
    })),
  };
  // NEO-496 — the sections each saved row already links, by row id. Null
  // when the caller did not say (`rowLinks` absent): then they are unknown.
  const rowLinkMap: Map<string, PlatformItem[]> | null =
    checklist?.rowLinks
      ? new Map(
          checklist.rowLinks.map((link) => [
            String(link.rowId),
            link.sections.map((section) => ({
              value: section.name,
              platformValue: section.sectionKey,
            })),
          ]),
        )
      : null;
  // Saved rows a checklist match points at: seeded even with no ids, so
  // the matched section has a set to join.
  const matchedRowIds = new Set(
    (checklist?.matches ?? []).flatMap((m) =>
      m.target.kind === "row" ? [String(m.target.rowId)] : [],
    ),
  );
  // The checklist keys each restored set was SAVED with, by Ready key, so
  // Save sends a row's keys only when they changed here.
  const savedChecklistKeys = new Map<string, string[]>();
  // An auto-match is one item from each of two sources.
  const halvesOf = (m: MatchedPair): [SourcedItem, SourcedItem] => [
    { source: "bsc", item: m.bsc },
    { source: "sportlots", item: m.sl },
  ];

  // platformValue → freshest PlatformItem, so restored rows show the current
  // marketplace display name rather than the NB title we saved them under.
  const byPv = bySource((key) => {
    const map = new Map<string, PlatformItem>();
    for (const item of unmatched[key]) map.set(item.platformValue, item);
    return map;
  });
  for (const m of initialData.autoMatched) {
    for (const { source, item } of halvesOf(m)) {
      byPv[source].set(item.platformValue, item);
    }
  }

  const toIds = (v: string | string[] | undefined): string[] =>
    typeof v === "string" ? [v] : Array.isArray(v) ? v : [];
  // A saved row's checklist links, or null when they are unknown.
  const savedSections = (
    row: (typeof existingRows)[number],
  ): PlatformItem[] | null => {
    if (!checklist) return [];
    if (!rowLinkMap) return null;
    return row.existingId ? (rowLinkMap.get(String(row.existingId)) ?? []) : [];
  };
  for (const sections of rowLinkMap?.values() ?? []) {
    for (const section of sections) {
      if (!byPv.checklist.has(section.platformValue)) {
        byPv.checklist.set(section.platformValue, section);
      }
    }
  }
  const savedIds = (
    row: (typeof existingRows)[number],
    key: SourceKey,
  ): string[] =>
    isMarketplaceSource(key)
      ? toIds(row.platformData[key])
      : (savedSections(row) ?? []).map((section) => section.platformValue);

  for (const row of existingRows) {
    const ids = bySource((key) => savedIds(row, key));
    const isMatchTarget =
      row.existingId !== undefined && matchedRowIds.has(String(row.existingId));
    if (SOURCE_KEYS.every((key) => ids[key].length === 0) && !isMatchTarget) {
      // Not seeded: a row with no marketplace ids has nothing to reconcile,
      // but it is still a set under this parent with this name.
      savedSiblings.push({ name: row.value, bsc: [], sportlots: [] });
      continue;
    }
    const key = `set-${seq++}`;
    savedSiblings.push({
      name: row.value,
      bsc: ids.bsc,
      sportlots: ids.sportlots,
      seededKey: key,
    });
    const linksUnknown = savedSections(row) === null;
    if (!linksUnknown) savedChecklistKeys.set(key, ids.checklist);
    ready.push({
      key,
      existingId: row.existingId,
      title: row.value,
      links: bySource((source) =>
        ids[source].map(
          (id) =>
            byPv[source].get(id) ?? { value: row.value, platformValue: id },
        ),
      ),
      confidence: 0,
      // NEO-291: project to the one field the modal edits. Callers hand
      // over the row's whole stored metadata (`setNamePrefix`,
      // `isBrandUnknown` and the rest), which tsc accepts structurally but
      // `storeReconciledOptions`' `v.object` rejects at runtime.
      metadata: row.metadata?.cardNumberPrefix
        ? { cardNumberPrefix: row.metadata.cardNumberPrefix }
        : undefined,
      ...(linksUnknown ? { checklistLinksUnknown: true as const } : {}),
    });
    for (const source of SOURCE_KEYS) {
      for (const id of ids[source]) used[source].add(id);
    }
  }

  // NEO-300: ids another NB row already holds (a grouped parallel, for
  // Sync Inserts). Seeded AFTER the restored rows so they never stop this
  // level's own rows coming back, and BEFORE the auto-matches so a grouped
  // set is not handed back as a fresh Ready set — which is exactly how a
  // Sync Inserts after Group Parallels re-created every grouped row.
  // NEO-305: ids another set in the brand holds are held the same way.
  const heldMarketplace = heldIdSets([
    ...(heldElsewhere?.rows ?? []),
    ...(heldInBrand?.rows ?? []),
  ]);
  const held: BySource<Set<string>> = {
    bsc: heldMarketplace.bsc,
    sportlots: heldMarketplace.sportlots,
    checklist: new Set<string>(),
  };
  // NEO-312: ids the caller says rows ELSEWHERE in the set hold
  // (`used*PlatformValues`) are held too. Before, they only trimmed Pending,
  // so after "Make insert of…" moved a SportLots link to another variant
  // type, the next sync auto-matched it straight back into Ready and Save
  // put that one link on a second NB row. Less the ids this sync's own
  // restored rows carry: a Sub-Variants caller's list includes its own
  // parallels, and those must keep coming back as this sync's rows.
  // `used` holds exactly the restored ids at this point.
  for (const source of SOURCE_KEYS) {
    for (const id of usedBySource[source]) {
      if (!used[source].has(id)) held[source].add(id);
    }
  }
  for (const source of SOURCE_KEYS) {
    for (const id of held[source]) used[source].add(id);
  }
  // The unheld half of an auto-match whose other half is held: an ordinary
  // unassigned marketplace set, so it goes to Pending rather than vanishing.
  const released = bySource<PlatformItem[]>(() => []);
  // Only the rows restored from `existingRows` take an attached half below;
  // the auto-match sets pushed after them are the reconciler's guesses, not
  // our data, and a second guess is not joined onto a first.
  const restoredCount = ready.length;

  // Auto-matches. These are suggestions the reconciler made; a pair that
  // collides with nothing arrives as a Ready set because 95%+ of them are
  // right, and a wrong one is one ✕ away from Pending. A pair that collides
  // on ONE half is not skipped whole: its other half is attached or released
  // (NEO-306, below), because a skipped half is a link nobody can make.
  for (const m of initialData.autoMatched) {
    const halves = halvesOf(m);
    const isHeld = halves.map((h) => held[h.source].has(h.item.platformValue));
    if (isHeld[0] !== isHeld[1]) {
      halves.forEach((h, i) => {
        if (!isHeld[i]) released[h.source].push(h.item);
      });
    }
    // A held half is never attached anywhere, and its unheld partner was
    // just released above: the NEO-300/305 path, untouched by NEO-306.
    if (isHeld[0] || isHeld[1]) continue;
    const isUsed = halves.map((h) => used[h.source].has(h.item.platformValue));
    if (isUsed[0] && isUsed[1]) continue;
    if (isUsed[0] || isUsed[1]) {
      // Exactly one half is already mapped. NEO-306: the SportLots review
      // files "Blue" as a parallel holding its SL id, and the next Sync
      // Parallels auto-matches BSC "Blue" with that same SL id. Skipping
      // the whole pair (the old behaviour) dropped BSC Blue on the floor:
      // in neither Ready nor Pending, so it could never be linked.
      //
      // The free half joins the ONE restored row that carries the used
      // half's id — matched by id, never by name — as an ordinary attached
      // chip the operator can ✕ back to Pending. The free half is held or
      // placed nowhere (`used` holds every held and restored id and every
      // id placed so far), so the attach duplicates nothing. A free half the
      // caller's `used*PlatformValues` names never reaches here: it is held
      // (NEO-312, above) and took the held branch. In every case with no
      // single row to join — no restored row carries that id (an earlier
      // auto-match placed it), or two do (a shared marketplace id) — it goes
      // to Pending, where it is handled like any loose item.
      const usedHalf = isUsed[0] ? halves[0] : halves[1];
      const free = isUsed[0] ? halves[1] : halves[0];
      const owners: number[] = [];
      for (let i = 0; i < restoredCount; i++) {
        const mapped = ready[i].links[usedHalf.source];
        if (mapped.some((it) => it.platformValue === usedHalf.item.platformValue)) {
          owners.push(i);
        }
      }
      if (owners.length === 1) {
        const row = ready[owners[0]];
        ready[owners[0]] = {
          ...row,
          links: {
            ...row.links,
            [free.source]: [...row.links[free.source], free.item],
          },
        };
        used[free.source].add(free.item.platformValue);
      } else {
        released[free.source].push(free.item);
      }
      continue;
    }
    ready.push({
      key: `set-${seq++}`,
      title: m.displayName,
      links: linksOf(...halves),
      confidence: m.confidence,
    });
    for (const h of halves) used[h.source].add(h.item.platformValue);
  }

  // NEO-496 — the checklist's auto-matches, made server side. Each section
  // joins the set its target is: a saved row, an auto-matched pair, or a
  // marketplace item (which becomes a set with it, as an auto-matched pair
  // of two marketplaces does). Several sections may join one set ("Base
  // Red" and "Base Rated Prospects Red" both join "Red"). A target that is
  // not there, is held, or is ambiguous leaves the section in Pending.
  // Nothing is created that the fetch did not already pair.
  const itemSets = new Map<string, number>();
  for (const match of checklist?.matches ?? []) {
    const section = byPv.checklist.get(match.sectionKey);
    if (!section || used.checklist.has(section.platformValue)) continue;
    const attachTo = (index: number) => {
      const row = ready[index];
      if (row.checklistLinksUnknown) return false;
      if (!row.links.checklist.some((i) => i.platformValue === section.platformValue)) {
        ready[index] = {
          ...row,
          links: { ...row.links, checklist: [...row.links.checklist, section] },
        };
      }
      used.checklist.add(section.platformValue);
      return true;
    };
    const target = match.target;
    let placed = false;
    if (target.kind === "row") {
      const owners = ready
        .map((set, index) => (set.existingId === target.rowId ? index : -1))
        .filter((index) => index >= 0);
      if (owners.length === 1) placed = attachTo(owners[0]);
    } else if (target.kind === "pair") {
      const owners = ready
        .map((set, index) =>
          set.links.bsc.some((i) => i.platformValue === target.bsc) &&
          set.links.sportlots.some((i) => i.platformValue === target.sportlots)
            ? index
            : -1,
        )
        .filter((index) => index >= 0);
      if (owners.length === 1) placed = attachTo(owners[0]);
    } else {
      const side = target.side;
      const pv = target.platformValue;
      const itemKey = `${side}\u0000${pv}`;
      const made = itemSets.get(itemKey);
      if (made !== undefined) {
        placed = attachTo(made);
      } else if (held[side].has(pv)) {
        placed = false;
      } else if (used[side].has(pv)) {
        // Already on a set (restored, or an auto-matched pair): join it when
        // exactly one set holds it.
        const owners = ready
          .map((set, index) =>
            set.links[side].some((i) => i.platformValue === pv) ? index : -1,
          )
          .filter((index) => index >= 0);
        if (owners.length === 1) placed = attachTo(owners[0]);
      } else {
        const item = byPv[side].get(pv);
        if (item) {
          ready.push({
            key: `set-${seq++}`,
            title: item.value,
            links: linksOf({ source: side, item }, { source: "checklist", item: section }),
            confidence: match.confidence,
          });
          used[side].add(pv);
          used.checklist.add(section.platformValue);
          itemSets.set(itemKey, ready.length - 1);
          placed = true;
        }
      }
    }
    if (!placed) released.checklist.push(section);
  }

  const pendingOf = (items: PlatformItem[], usedIds: Set<string>) => {
    const seen = new Set<string>();
    return items.filter((it) => {
      if (usedIds.has(it.platformValue) || seen.has(it.platformValue)) {
        return false;
      }
      seen.add(it.platformValue);
      return true;
    });
  };
  const state: ReconciliationState = {
    ready,
    pending: bySource((source) =>
      pendingOf([...unmatched[source], ...released[source]], used[source]),
    ),
    seq,
  };

  // NEO-1108 — Jason, 2026-12-31: "default to keep and allow the user to
  // remove them if they want"; "If the checklist is the only source with
  // lists, they all start kept. With two or more sources, lists that didn't
  // match stay Pending as they do today." Kept by the dialog's own "Keep
  // all". Only the sections of the dialog's kind, and only while no saved row
  // has a checklist link: a section removed and saved without stays Pending
  // on the next open. Unknown links (`rowLinks` absent) keep nothing. A section
  // whose name the matcher found tied (`tiedSectionKeys`, e.g. two saved rows)
  // stays Pending for the operator, never a new set.
  const checklistOnly =
    initialData.autoMatched.length === 0 &&
    initialData.unmatchedBsc.length === 0 &&
    initialData.unmatchedSl.length === 0;
  if (!checklistOnly || checklist?.rowLinks?.length !== 0) {
    return { state, savedSiblings, savedChecklistKeys };
  }
  const ownKind = new Set(
    checklist.sections
      .filter((section) => section.kind === checklist.scope)
      .map((section) => section.sectionKey),
  );
  const tied = new Set(checklist.tiedSectionKeys ?? []);
  const kept = reconcileSources(state, {
    type: "PROMOTE_SOLO_MANY",
    source: "checklist",
    items: state.pending.checklist.filter(
      (item) => ownKind.has(item.platformValue) && !tied.has(item.platformValue),
    ),
  });
  return { state: kept, savedSiblings, savedChecklistKeys };
}


/** Same members, any order. */
function sameKeys(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const have = new Set(a);
  return b.every((key) => have.has(key));
}

/** What `reconciledItemsOf` reads beside the dialog's Ready sets. */
export type ReconciledItemsContext = {
  /** The columns the dialog lined up (marketplaces, plus the checklist when it has one). */
  sources: readonly SourceDescriptor[];
  hasChecklist: boolean;
  /** The checklist keys each restored set was SAVED with, by Ready key. */
  savedChecklistKeys: ReadonlyMap<string, string[]>;
  insertPlacement: InsertPlacementOptions | undefined;
  /** Where the operator filed each unsaved set, by the set's key. */
  placements: Readonly<Record<string, Placement>>;
};

/**
 * What Save hands back: one item per Ready set. Anything left in Pending is
 * intentionally discarded — SL especially returns siblings from other
 * variantTypes that don't belong here.
 */
export function reconciledItemsOf(
  state: ReconciliationState,
  { sources, hasChecklist, savedChecklistKeys, insertPlacement, placements }: ReconciledItemsContext,
): ReconciledResult["items"] {
  const items: ReconciledResult["items"] = state.ready.map((set) => {
    // Marketplace ids go to `platformData`, one key per marketplace with
    // any, and each id's display name to `platformLabels`.
    const platformData: ReconciledResult["items"][number]["platformData"] = {};
    const platformLabels: Partial<
      Record<MarketplaceSourceKey, { id: string; label: string }[]>
    > = {};
    for (const source of sources) {
      if (source.kind !== "marketplace") continue;
      const linked = set.links[source.key];
      if (linked.length === 0) continue;
      platformData[source.key] = linked.map((i) => i.platformValue);
      platformLabels[source.key] = linked.map((i) => ({
        id: i.platformValue,
        label: i.value,
      }));
    }
    // A set whose title was cleared takes its first linked item's name.
    let fallbackTitle = "";
    for (const source of sources) {
      const first = set.links[source.key][0];
      if (first?.value) {
        fallbackTitle = defaultTitleOf(source.key, first);
        break;
      }
    }

    // NEO-496 — the checklist sections, only when Save must say them: a
    // new set holding any, or a saved row whose links were known and
    // changed here. Absent leaves the row's links exactly as they are,
    // which is the only safe answer for links nobody here could see.
    const sectionKeys = set.links.checklist.map((i) => i.platformValue);
    let checklistSectionKeys: string[] | undefined;
    if (hasChecklist && !set.checklistLinksUnknown) {
      if (set.existingId === undefined) {
        if (sectionKeys.length > 0) checklistSectionKeys = sectionKeys;
      } else {
        const saved = savedChecklistKeys.get(set.key) ?? [];
        if (!sameKeys(saved, sectionKeys)) checklistSectionKeys = sectionKeys;
      }
    }
    const hasMarketplaceId = Object.keys(platformData).length > 0;

    return {
      // Undefined for a set built in this dialog, which is exactly right:
      // the store then falls through to its id/value matcher.
      existingId: set.existingId,
      value: set.title.trim() || fallbackTitle,
      platformData,
      ...(Object.keys(platformLabels).length > 0 ? { platformLabels } : {}),
      metadata: set.metadata,
      // NEO-325: a set the operator made its own is matched by identity
      // only, so a SportLots twin saved after its namesake is stored as
      // its own row rather than withheld against the namesake by name.
      // NEO-496: a new set from the checklist alone has no id to be
      // matched by, so it too is its own set rather than a name match.
      ...(set.ownSet ||
      (set.existingId === undefined &&
        !hasMarketplaceId &&
        checklistSectionKeys !== undefined)
        ? { identityOnly: true as const }
        : {}),
      ...(checklistSectionKeys !== undefined ? { checklistSectionKeys } : {}),
      // NEO-729 — only a set that is still unsaved, and only when the
      // caller offered the control.
      ...(insertPlacement !== undefined &&
      set.existingId === undefined &&
      placements[set.key] !== undefined
        ? { placement: placements[set.key] }
        : {}),
    };
  });
  return items;
}
