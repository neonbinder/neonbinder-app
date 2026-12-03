import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { liveSearchParams, noteSearchWrite } from "@/components/SetSelector/live-search-params";
import BuildLedger, { summarizeBuild, type BuildLedgerRow, type BuildRowState } from "@/components/SetUp/BuildLedger";
import CardPairingModal, { type PairingCard } from "@/components/SetSelector/CardPairingModal";
import TidyUpWalk, { type TidyRunProgress } from "@/components/SetSelector/tidy/TidyUpWalk";
import { faceHeaderFromChain } from "@/components/SetSelector/tidy/face-header";
import { cardsLeftText } from "@/components/SetSelector/tidy/walk-order";
import { useTidyWalkUrl } from "@/components/SetSelector/tidy/useTidyWalkUrl";
import { resetSitting } from "@/components/SetSelector/tidy/walk-order";
import { tidyUpTitleFromChain } from "@/components/SetSelector/WizardChrome";
import { TIDY_ALL_KEY, TIDY_ALL_PARAM, nowhereToFocus, useTidyAll } from "@/components/SetUp/useTidyAll";
import { StepFooter } from "./footer-host";
import { IDS, optionId, type DemoStore } from "./demo-store";
import { BUILD_ROWS, ROW_BY_ID, SET_NAME, matchSeeds, type PairCardSeed, type VariantRow } from "./fixture";
import type { RowDisplay, SetUp } from "./state";
import type { StepProps } from "./step-types";

/**
 * Step 8: the build, and everything that needs the admin, in one ledger. One
 * line per insert or parallel, at most one action at the line's end:
 *
 *   Match Cards   opens the real Match Cards dialog; confirming sends the row
 *                 back to building.
 *   Tidy Up       opens the real Tidy Up walk for that row's cards.
 *   Try again     builds the row once more.
 *   Skip          beside Try again: sets the row aside (its parallels with it);
 *                 it counts as finished so Done unlocks.
 *
 * A parallel waits on its parent and starts on its own once the parent is
 * matched and tidied. The build reads what the fetch stored; it never goes
 * back to a marketplace.
 */

const cardsText = (n: number) => `${n.toLocaleString("en-US")} ${n === 1 ? "card" : "cards"}`;

function pairingCards(row: VariantRow) {
  const seeds = matchSeeds(row.id);
  const bscSet = row.bsc?.id;
  const slSet = row.sl?.id;
  const both = (seed: PairCardSeed): PairingCard => ({
    cardNumber: seed.numbers?.bsc ?? seed.n,
    cardName: seed.name,
    ...(seed.numbers ? { sourceNumbers: { bsc: seed.numbers.bsc, sportlots: seed.numbers.sportlots } } : {}),
    platformData: {
      bsc: { ref: `bsc-${seed.n}`, setId: bscSet },
      sportlots: { ref: `#${seed.numbers?.sportlots ?? seed.n} ${seed.name}`, setId: slSet },
    },
  });
  return {
    autoMatched: seeds
      .filter((s) => !s.only)
      // NEO-717: the demo's pairs say how they were made, as the live fetch's do.
      .map((s) => ({ card: both(s), confidence: s.confidence ?? 1, pairedBy: "name" as const })),
    unmatchedBsc: seeds
      .filter((s) => s.only === "bsc")
      .map<PairingCard>((s) => ({
        cardNumber: s.n,
        cardName: s.name,
        platformData: { bsc: { ref: `bsc-${s.n}`, setId: bscSet } },
        unmatched: "sl",
      })),
    unmatchedSl: seeds
      .filter((s) => s.only === "sl")
      .map<PairingCard>((s) => ({
        cardNumber: s.n,
        cardName: s.name,
        platformData: { sportlots: { ref: `#${s.n} ${s.name}`, setId: slSet } },
        unmatched: "bsc",
      })),
  };
}

export default function BuildStep({ setUp, store }: StepProps & { store: DemoStore }) {
  const navigate = useNavigate();
  const { startBuild } = setUp;
  const [matching, setMatching] = useState<string | null>(null);
  const [params] = useSearchParams();
  const walk = useTidyWalkUrl();
  const walkRowId = walk.location.kind !== "closed" ? params.get("row") : null;
  const walkRow = walkRowId ? ROW_BY_ID.get(walkRowId) : undefined;
  const actionRefs = useRef(new Map<string, HTMLButtonElement | null>());
  const headingRef = useRef<HTMLParagraphElement | null>(null);
  const openedFor = useRef<string | null>(null);
  // Between two rows of a Tidy Up All run it answers "nowhere" (see `useTidyAll`).
  const switchingRef = useRef<() => boolean>(() => false);
  // Handed back to when the walk closes: the opener's button if it is still there, else the ledger's headline.
  const restoreRef = useMemo<RefObject<HTMLElement | null>>(
    () =>
      ({
        get current(): HTMLElement | null {
          if (switchingRef.current()) return nowhereToFocus();
          return (openedFor.current ? actionRefs.current.get(openedFor.current) : null) ?? headingRef.current;
        },
      }) as RefObject<HTMLElement | null>,
    [],
  );

  useEffect(() => {
    startBuild();
  }, [startBuild]);

  const display = (row: VariantRow) => setUp.displayStatus(row.id);

  const pairing = useMemo(() => (matching ? pairingCards(ROW_BY_ID.get(matching)!) : null), [matching]);

  const openTidy = useCallback(
    (rowId: string) => {
      openedFor.current = rowId;
      // A new sitting: anything skipped last time is offered again (as CardChecklist.openTidyWalk).
      resetSitting(optionId(rowId));
      // The walk's own write starts from this one, so the row it walks and
      // `?tidy=first` land in one history entry.
      const next = new URLSearchParams(liveSearchParams(params));
      next.set("row", rowId);
      next.delete(TIDY_ALL_PARAM);
      noteSearchWrite(next);
      walk.open();
    },
    [params, walk],
  );

  const parentName = (row: VariantRow): string => {
    const id = store.get(optionId(row.id))?.parentId;
    const parent = id ? store.get(id) : null;
    return parent && parent._id !== IDS.insertsType && parent._id !== IDS.parallelsType
      ? parent.value
      : row.parentId
        ? (ROW_BY_ID.get(row.parentId)?.name ?? "its parent")
        : "its parent";
  };

  const statusText = (row: VariantRow, status: RowDisplay): string => {
    switch (status) {
      case "queued":
        return "Waiting";
      case "building":
        return "Building…";
      case "done":
        return `Built ${cardsText(row.checklistCount)}`;
      case "held":
        return `Waiting on ${parentName(row)}`;
      case "matching":
        return "Needs matching";
      case "tidy":
        return `Built · ${cardsLeftText(setUp.tidyCount(row.id))}`;
      case "failed":
        return "Didn't finish";
      case "skipped":
        return "Skipped";
    }
  };

  // The row just skipped, until it reads Skipped and focus has moved on.
  const skippedRow = useRef<string | null>(null);
  const skipRow = (rowId: string) => {
    skippedRow.current = rowId;
    setUp.skipRow(rowId);
  };

  const ledgerRows: BuildLedgerRow[] = BUILD_ROWS.map((row) => {
    const status = display(row);
    const stored = store.get(optionId(row.id));
    const base = {
      key: row.id,
      name: row.name,
      indented: stored?.level === "parallel" || row.kind === "baseParallel",
      state: status satisfies RowDisplay as BuildRowState,
      text: statusText(row, status),
    };
    switch (status) {
      case "matching":
        return {
          ...base,
          action: { label: "Match Cards", ariaLabel: `Match Cards for ${row.name}`, onPress: () => setMatching(row.id) },
        };
      case "tidy":
        return {
          ...base,
          action: {
            label: "Tidy Up",
            ariaLabel: `Tidy Up for ${row.name}`,
            onPress: () => openTidy(row.id),
          },
        };
      case "failed":
        return {
          ...base,
          action: { label: "Try again", ariaLabel: `Try again for ${row.name}`, onPress: () => setUp.retryRow(row.id) },
          secondaryAction: { label: "Skip", ariaLabel: `Skip ${row.name}`, onPress: () => skipRow(row.id) },
        };
      default:
        return base;
    }
  });
  const { finished, needYou } = summarizeBuild(ledgerRows);

  // The skipped row has no button now: focus goes to the next row that needs you
  // (after it, then from the top), else the ledger's headline.
  useEffect(() => {
    const rowId = skippedRow.current;
    if (!rowId) return;
    const at = ledgerRows.findIndex((row) => row.key === rowId);
    if (at === -1 || ledgerRows[at].state !== "skipped") return;
    skippedRow.current = null;
    const needs = (row: BuildLedgerRow) =>
      row.action !== undefined && (row.state === "matching" || row.state === "tidy" || row.state === "failed");
    const next = [...ledgerRows.slice(at + 1), ...ledgerRows.slice(0, at)].find(needs);
    (next ? actionRefs.current.get(next.key) : headingRef.current)?.focus();
  });

  // Tidy Up All: the same walk, row after row (`?tidyAll=1`), in ledger order.
  const tidyRows = ledgerRows.map((row) => ({
    id: row.key,
    tidy: row.state === "tidy",
    count: row.state === "tidy" ? setUp.tidyCount(row.key) : 0,
  }));
  const tidyAll = useTidyAll({ walk, params, rowId: walkRowId, rows: tidyRows });
  useEffect(() => {
    switchingRef.current = tidyAll.switching;
  }, [tidyAll.switching]);
  const openTidyAll = () => {
    const first = tidyRows.find((row) => row.tidy);
    if (!first) return;
    openedFor.current = TIDY_ALL_KEY;
    // Every row starts a new sitting with the run (not on the row switch inside it).
    for (const row of tidyRows) if (row.tidy) resetSitting(optionId(row.id));
    tidyAll.start(first.id);
  };

  return (
    <div className="space-y-4">
      <h2 tabIndex={-1} className="w-fit rounded-sm text-lg font-semibold text-ink focus:outline-none">
        Build
      </h2>
      <BuildLedger
        rows={ledgerRows}
        actionRefs={actionRefs}
        headingRef={headingRef}
        tidyAll={{ label: "Tidy Up All", ariaLabel: "Tidy Up All", onPress: openTidyAll }}
      />

      {matching && pairing && (
        <CardPairingModal
          isOpen
          onClose={() => setMatching(null)}
          onConfirm={async () => {
            setUp.confirmMatch(matching);
            setMatching(null);
          }}
          setLabel={`${SET_NAME} ${ROW_BY_ID.get(matching)!.name}`}
          initialData={pairing}
          sources={["bsc", "sportlots"]}
        />
      )}

      {walkRow && (
        <WalkFor
          // Each row of a Tidy Up All run starts a fresh walk.
          key={walkRow.id}
          row={walkRow}
          store={store}
          onClose={walk.close}
          onFinished={tidyAll.active ? tidyAll.onFinished : undefined}
          run={tidyAll.run}
          restoreRef={restoreRef}
        />
      )}

      <StepFooter
        nextLabel="Done"
        onNext={() => navigate("/demo")}
        held={!finished}
        reason={needYou > 0 ? `${needYou} still ${needYou === 1 ? "needs" : "need"} you.` : "Still building."}
      />
    </div>
  );
}

function WalkFor({
  row,
  store,
  onClose,
  onFinished,
  run,
  restoreRef,
}: {
  row: VariantRow;
  store: DemoStore;
  onClose: () => void;
  onFinished?: (cleared: number) => void;
  run?: TidyRunProgress;
  restoreRef: RefObject<HTMLElement | null>;
}) {
  const leafId = optionId(row.id);
  const chain = store.chain(leafId);
  const face = faceHeaderFromChain(chain);
  return (
    <TidyUpWalk
      leafId={leafId}
      sportId={IDS.sport}
      setName={face.setName}
      season={face.season}
      variantName={face.variantName}
      variantKind={face.variantKind}
      title={tidyUpTitleFromChain(chain)}
      cards={store.cardsFor(leafId)}
      restoreFocusRef={restoreRef}
      onClose={onClose}
      onFinished={onFinished}
      run={run}
      // The walk ends back at the ledger, as in the wizard.
      skipSummary
    />
  );
}
