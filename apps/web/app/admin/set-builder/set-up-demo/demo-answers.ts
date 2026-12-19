import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { DemoClient } from "./demo-client";
import { DemoStore, IDS, type Option, type OptionId } from "./demo-store";
import { PLAYER_BY_ID, TEAMS, TEAM_BY_ID } from "./people";
import { titleForStoredCard } from "@/convex/storedCardTitle";
import type { Doc } from "@/convex/_generated/dataModel";
import { teamFullName } from "@/lib/teams/team-name";
import { STARTING_TAGS } from "@/lib/cards/staff-code-tokens";

/**
 * NEO-681 — what the demo's fake Convex client answers.
 *
 * Each answer is typed by the real function's args and return, so a change to
 * a query's shape fails the typecheck here instead of the demo. They are pure
 * reads of the store (queries) or edits of it (mutations); none reaches a
 * network.
 */

const IDS_SPORT = IDS.sport;
const MLB = { _id: "lg_mlb" as Id<"leagues">, name: "Major League Baseball", abbreviation: "MLB", level: "major" as const };

/** The leaf's own value, `""` clearing it (the server's rule: "attribute gone" is absence). */
function withFeature(o: Option, key: string, value: string): Option {
  const features = { ...(o.features ?? {}) };
  if (value === "") delete features[key];
  else features[key] = value;
  return { ...o, features };
}

export function registerSelectorAnswers(client: DemoClient, store: DemoStore) {
  client
    .answerQuery(api.selectorOptions.getSelectorOptionById, ({ id }) => store.get(id))
    // NEO-381: the demo's cards have no stock photos (Tidy's drawn card and the
    // stock photo field read them); uploads stay unanswered.
    .answerQuery(api.catalogPhotos.forCards, () => [])
    .answerQuery(api.selectorOptions.getAncestorChain, ({ id }) =>
      store.chain(id).map((o) => ({
        _id: o._id,
        level: o.level,
        value: o.value,
        platformData: o.platformData,
        ...(o.platformLabels ? { platformLabels: o.platformLabels } : {}),
        ...(o.platformFacets ? { platformFacets: o.platformFacets } : {}),
        ...(o.metadata ? { metadata: o.metadata } : {}),
        ...(o.features ? { features: o.features } : {}),
        ...(o.teamIds ? { teamIds: o.teamIds } : {}),
        noTeam: o.noTeamDefault !== undefined && (o.teamIds ?? []).length === 0,
      })),
    )
    .answerQuery(api.selectorOptions.getSelectorOptions, ({ level, parentId }) =>
      store.childrenOf(level, parentId),
    )
    .answerQuery(api.selectorOptions.getInsertTreeByVariantType, ({ variantTypeId }) =>
      store.childrenOf("insert", variantTypeId).map((insert) => ({
        insert,
        parallels: store.childrenOf("parallel", insert._id),
      })),
    )
    .answerMutation(api.selectorOptions.applyParallelGroupings, (args) => {
      const children = (id: OptionId) =>
        [...store.options.values()].filter((o) => o.parentId === id).map((o) => o._id);
      const relink = (id: OptionId) => store.patch(id, (o) => ({ ...o, children: children(id) }));
      const move = (rowId: OptionId, level: "insert" | "parallel", parentId: OptionId) => {
        const before = store.get(rowId)?.parentId as OptionId | undefined;
        store.patch(rowId, (o) => ({ ...o, level, parentId }));
        if (before) relink(before);
        relink(parentId);
      };
      for (const d of args.demotions) move(d.parallelId, "insert", args.variantTypeId);
      for (const r of args.reparentings ?? []) move(r.parallelId, "parallel", r.newInsertId);
      for (const p of args.promotions) move(p.insertId, "parallel", p.targetInsertId);
      return {
        success: true,
        promoted: args.promotions.length,
        demoted: args.demotions.length,
        reparented: (args.reparentings ?? []).length,
        skipped: [],
      };
    })
    .answerMutation(api.selectorOptions.setSelectorOptionFeature, ({ selectorOptionId, key, value }) => {
      store.patch(selectorOptionId, (o) => withFeature(o, key, value));
      return null;
    })
    .answerMutation(api.autographFormat.setAutographFormat, ({ selectorOptionId, value }) => {
      store.patch(selectorOptionId, (o) => withFeature(o, "autographFormat", value));
      // The leaf's AU cards take the format (the real mutation's cascade).
      for (const card of store.cardsFor(selectorOptionId)) {
        if (!card.attributes?.includes("AU")) continue;
        store.patchCard(card._id, (c) => ({
          ...c,
          features: { ...(c.features ?? {}), autographed: value || "None" },
        }));
      }
      return null;
    })
    .answerMutation(api.selectorOptions.setSelectorOptionCardNumberPrefix, ({ id, cardNumberPrefix }) => {
      store.patch(id, (o) => {
        const metadata = { ...(o.metadata ?? {}) };
        const prefix = cardNumberPrefix.trim();
        if (prefix) metadata.cardNumberPrefix = prefix;
        else delete metadata.cardNumberPrefix;
        return { ...o, metadata };
      });
      return null;
    })
    .answerMutation(api.selectorOptions.setSelectorOptionListingShortName, ({ id, listingShortName }) => {
      store.patch(id, (o) => {
        const metadata = { ...(o.metadata ?? {}) };
        const name = listingShortName.trim();
        if (name) metadata.listingShortName = name;
        else delete metadata.listingShortName;
        return { ...o, metadata };
      });
      return null;
    })
    .answerMutation(api.selectorOptions.setSelectorOptionParallelsNameThemselves, ({ id, on }) => {
      store.patch(id, (o) => {
        const metadata = { ...(o.metadata ?? {}) };
        if (on) metadata.parallelsNameThemselves = true;
        else delete metadata.parallelsNameThemselves;
        return { ...o, metadata };
      });
      return null;
    })
    // Making a row into an insert is the Set Builder's own move, not this wizard's.
    .answerQuery(api.setInsertConversion.getMakeInsertEligibility, () => ({ eligible: false }))
    .answerQuery(api.setInsertConversion.getMakeInsertTargets, () => ({ ok: false as const, reason: "Not part of this walkthrough." }))
    .answerQuery(api.setParallelConversion.getSetToParallelEligibility, () => ({ eligible: false }))
    .answerQuery(api.setParallelConversion.getSetToParallelTargets, () => ({ ok: false as const, reason: "Not part of this walkthrough." }))
    .answerQuery(api.brandView.getBrandsForYearOfSet, () => [])
    .answerQuery(api.cardPlayersBulk.cardPlayerDefaults, () => null)
    // The Attributes drawer names no player of its own; Tidy Up reads players through cardContext.
    .answerQuery(api.players.getManyByIds, () => [])
    .answerQuery(api.players.list, () => [])
    .answerQuery(api.setParallelConversion.getParallelPromotionEligibility, () => ({ eligible: false as const }))
    .answerQuery(api.selectorOptions.getSelectorOptionLeagues, () => ({
      own: null,
      effective: [MLB],
      inheritedFrom: null,
      sportLeagues: [MLB],
    }));
}

export function registerChecklistAnswers(client: DemoClient, store: DemoStore) {
  client
    // NEO-915: the checklist preview reads the tags in force (the real list is
    // admin-only). The demo is logged out and has no table: the starting tags
    // with their chip and name, sorted as the real list returns them.
    .answerQuery(api.attributeTags.list, () =>
      [...STARTING_TAGS]
        .sort((a, b) => (a.token < b.token ? -1 : a.token > b.token ? 1 : 0))
        .map((tag) => ({
          token: tag.token,
          meaning: {
            ...(tag.chip !== undefined ? { chip: tag.chip } : {}),
            ...(tag.name !== undefined ? { name: tag.name } : {}),
          },
          lastUpdated: 0,
        })),
    )
    .answerQuery(api.publishedChecklists.getForSet, () =>
      store.checklist
        ? {
            checklistId: store.checklist.checklistId as Id<"publishedChecklists">,
            fileName: store.checklist.fileName,
            format: store.checklist.format,
            sectionCount: store.checklist.sectionCount,
            rowCount: store.checklist.rowCount,
            byteSize: store.checklist.byteSize,
            finishedAt: store.checklist.finishedAt,
          }
        : null,
    )
    .answerMutation(api.publishedChecklists.start, () => ({
      checklistId: "pc_uploading" as Id<"publishedChecklists">,
    }))
    .answerMutation(api.publishedChecklists.addSections, ({ sections }) => ({
      sectionCount: sections.length,
      rowCount: sections.reduce((n, s) => n + s.rows.length, 0),
      byteSize: 0,
    }))
    .answerMutation(api.publishedChecklists.finish, ({ sectionCount, rowCount }) => {
      store.checklist = {
        checklistId: "pc_demo",
        fileName: "Uploaded checklist",
        format: "xlsx",
        sectionCount,
        rowCount,
        byteSize: 0,
        finishedAt: Date.now(),
      };
      return null;
    })
    .answerMutation(api.publishedChecklists.remove, () => {
      const had = store.checklist !== null;
      store.checklist = null;
      return { removed: had };
    });
}

const DAY = 24 * 60 * 60 * 1000;

/**
 * The listing title preview: production's own `titleForStoredCard`, reading
 * the demo's rows through the one method it asks of a database, `get`.
 */
function previewTitle(store: DemoStore, cardId: string) {
  const found = store.findCard(cardId);
  if (!found) throw new Error(`Set Up demo: no card ${cardId}`);
  const card = { ...found.card, selectorOptionId: found.leafId } as unknown as Doc<"cardChecklist">;
  const db = {
    get: async (id: string) => store.get(id) ?? PLAYER_BY_ID.get(id) ?? TEAM_BY_ID.get(id) ?? null,
  } as never;
  return titleForStoredCard({ db }, card).then(
    ({ title, fits, firstNameLost, shortNameUsed, tidyUp, coreFits, dropped, inputs }) => ({
      title,
      fits,
      firstNameLost,
      ...(shortNameUsed ? { shortNameUsed: true as const } : {}),
      tidyUp,
      coreFits,
      dropped,
      inputs,
    }),
  );
}

/** Tidy Up: what the open card's tiles read and write. */
export function registerTidyAnswers(client: DemoClient, store: DemoStore) {
  const teamsOnCard = (cardId: string) => store.findCard(cardId)?.card.teamOnCardIds ?? [];
  client
    .answerQuery(api.tidyCards.cardContext, ({ cardId }) => {
      const found = store.findCard(cardId);
      if (!found) return null;
      const { card } = found;
      const players = (card.playerIds ?? []).flatMap((id) => {
        const p = PLAYER_BY_ID.get(id);
        if (!p) return [];
        return [
          {
            playerId: p.id,
            name: p.name,
            sportId: IDS_SPORT,
            stints: p.stints.map((s) => ({
              teamId: s.teamId,
              teamName: teamFullName(TEAM_BY_ID.get(s.teamId)!),
              ...(s.fromYear ? { fromYear: s.fromYear } : {}),
              ...(s.toYear ? { toYear: s.toYear } : {}),
            })),
            stintsMore: false,
          },
        ];
      });
      return {
        cardId: card._id,
        names: (card.playerLinks ?? []).map((l, order) => ({
          kind: "player" as const,
          nameNormalized: l.nameOnCard.toLowerCase(),
          printed: l.nameOnCard,
          order,
          pending: false,
          playerId: l.playerId,
        })),
        players,
        playersMore: false,
        cameos: [],
        teams: teamsOnCard(cardId).map((teamId) => ({
          teamId,
          name: teamFullName(TEAM_BY_ID.get(teamId)!),
          onCard: true,
          candidate: false,
        })),
      };
    })
    .answerAction(api.selectorOptions.tidyLeafFacts, () => ({
      unknownPlayers: [],
      unknownTeams: [],
      ambiguousPlayers: [],
      autoLinkedCount: 0,
      gateItems: [],
      setPickNames: [],
    }))
    .answerQuery(api.cardChecklist.teamSuggestionsForPreview, ({ players }) => ({
      // The set's year, so "in the window" means 2025 and 2026.
      setYear: 2026,
      sportId: IDS_SPORT,
      setLeagueIds: [MLB._id],
      setLeagueId: MLB._id,
      teamNames: [],
      players: players.map((entry) => {
        const p = entry.playerId ? PLAYER_BY_ID.get(entry.playerId) : undefined;
        if (!p) return { playerId: null, answer: null, candidates: [] };
        const named = (teamId: Id<"teams">) => ({
          teamId,
          name: teamFullName(TEAM_BY_ID.get(teamId)!),
          rank: 0,
        });
        // The production tiers, for this data: a stint overlapping 2025-2026.
        const inWindow = p.stints.filter((s) => (s.fromYear ?? 0) <= 2026 && (s.toYear ?? 9999) >= 2025);
        const stints = p.stints.flatMap((s) => (s.fromYear ? [{ teamId: s.teamId, fromYear: s.fromYear, ...(s.toYear ? { toYear: s.toYear } : {}) }] : []));
        return {
          playerId: p.id,
          answer:
            inWindow.length === 1
              ? { tier: "oneTeamInWindow" as const, teams: [named(inWindow[0].teamId)] }
              : null,
          candidates: inWindow.map((s) => named(s.teamId)),
          stints,
        };
      }),
    }))
    .answerQuery(api.teams.getManyByIds, ({ ids }) => ids.flatMap((id) => TEAM_BY_ID.get(id) ?? []))
    .answerQuery(api.teams.pickerCandidates, ({ query }) =>
      TEAMS.filter((t) => teamFullName(t).toLowerCase().includes(query.trim().toLowerCase())).map((team) => ({
        team,
        tier: 4 as const,
      })),
    )
    .answerQuery(api.teams.erasByNameAndSport, () => [])
    .answerMutation(api.selectorOptions.updateCard, async ({ id, teamOnCardIds }) => {
      if (teamOnCardIds) store.patchCard(id, (c) => ({ ...c, teamOnCardIds }));
      // "Regenerate": the title is rebuilt by production's own title writer.
      const { title } = await previewTitle(store, id);
      store.patchCard(id, (c) => ({ ...c, listingTitle: title }));
      return null;
    })
    .answerMutation(api.cardChecklist.confirmCardNoTeam, ({ cardId }) => {
      store.patchCard(cardId, (c) => ({ ...c, teamNoneConfirmedAt: Date.now() - DAY }));
      return { confirmed: true, stamped: true };
    })
    .answerMutation(api.selectorOptions.deleteCard, ({ id }) => {
      store.removeCard(id);
      return null;
    })
    .answerMutation(api.selectorOptions.setCardFeature, ({ cardChecklistId, key, value }) => {
      store.patchCard(cardChecklistId, (c) => {
        const features = { ...(c.features ?? {}) };
        if (value === "") delete features[key];
        else features[key] = value;
        return { ...c, features };
      });
      return null;
    })
    .answerMutation(api.tidyCards.applyTeamToPlayerCards, ({ teamIds, cardIds }) => {
      for (const id of cardIds) store.patchCard(id, (c) => ({ ...c, teamOnCardIds: teamIds }));
      return { applied: cardIds.length, skipped: 0 };
    })
    .answerQuery(api.selectorOptions.previewListingTitle, ({ cardId }) => previewTitle(store, cardId))
    .answerMutation(api.tidyCards.saveCard, () => null)
    // NEO-694: the walk's open pass and its name lookups. The demo's cards carry
    // no waiting names, so nothing is linked, nothing is left unvisited, and a
    // lookup reads ready with nothing to add.
    .answerMutation(api.tidyCards.linkOnOpen, () => null)
    .answerMutation(api.tidyCards.linkOnOpenCards, () => ({ linked: [], unvisited: [] }))
    // NEO-862: nothing waits and no name is a set pick, so the walk never asks.
    .answerAction(api.tidyCards.linkSetPicks, () => ({ linked: [], wrote: false }))
    .answerMutation(api.tidyLookups.enqueue, ({ items }) =>
      items.map((_, i) => `demo_tidy_lookup_${i}` as Id<"tidyLookups">),
    )
    .answerMutation(api.tidyLookups.retry, () => null)
    .answerAction(api.tidyLookups.runNow, () => null)
    .answerMutation(api.tidyLookups.forgetLeaf, () => null)
    .answerQuery(api.tidyLookups.nameLookup, () => ({ status: "ready" as const }));
}
