import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { liveSearchParams, noteSearchWrite } from "@/components/SetSelector/live-search-params";
import BuildLedger, { summarizeBuild, type BuildLedgerRow, type BuildRowState } from "@/components/SetUp/BuildLedger";
import CardPairingModal, { type PairingCard } from "@/components/SetSelector/CardPairingModal";
import TidyUpWalk from "@/components/SetSelector/tidy/TidyUpWalk";
import { faceHeaderFromChain } from "@/components/SetSelector/tidy/face-header";
import { cardsLeftText } from "@/components/SetSelector/tidy/walk-order";
import { useTidyWalkUrl } from "@/components/SetSelector/tidy/useTidyWalkUrl";
import { tidyUpTitleFromChain } from "@/components/SetSelector/WizardChrome";
import { StepFooter } from "./footer-host";
import { IDS, optionId, type DemoStore } from "./demo-store";
import { BUILD_ROWS, ROW_BY_ID, SET_NAME, matchSeeds, type PairCardSeed, type VariantRow } from "./fixture";
import type { RowDisplay, SetUp } from "./state";
import type { StepProps } from "./step-types";

/**
 * Step 9: the build, and everything that needs the admin, in one ledger. One
 * line per insert or parallel, at most one action at the line's end:
 *
 *   Match Cards   opens the real Match Cards dialog; confirming sends the row
 *                 back to building.
 *   Tidy Up (N)   opens the real Tidy Up walk for that row's cards.
 *   Try again     builds the row once more.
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
    autoMatched: seeds.filter((s) => !s.only).map((s) => ({ card: both(s), confidence: s.confidence ?? 1 })),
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
  const restoreRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    startBuild();
  }, [startBuild]);

  const display = (row: VariantRow) => setUp.displayStatus(row.id);

  const pairing = useMemo(() => (matching ? pairingCards(ROW_BY_ID.get(matching)!) : null), [matching]);

  const openTidy = useCallback(
    (rowId: string) => {
      restoreRef.current = actionRefs.current.get(rowId) ?? null;
      // The walk's own write starts from this one, so the row it walks and
      // `?tidy=first` land in one history entry.
      const next = new URLSearchParams(liveSearchParams(params));
      next.set("row", rowId);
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
    }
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
            label: `Tidy Up (${setUp.tidyCount(row.id)})`,
            ariaLabel: `Tidy Up ${row.name}: ${cardsLeftText(setUp.tidyCount(row.id))}`,
            onPress: () => openTidy(row.id),
          },
        };
      case "failed":
        return {
          ...base,
          action: { label: "Try again", ariaLabel: `Try again for ${row.name}`, onPress: () => setUp.retryRow(row.id) },
        };
      default:
        return base;
    }
  });
  const { finished, needYou } = summarizeBuild(ledgerRows);

  return (
    <div className="space-y-4">
      <h2 tabIndex={-1} className="w-fit rounded-sm text-lg font-semibold text-ink focus-outline">
        Build
      </h2>
      <BuildLedger rows={ledgerRows} actionRefs={actionRefs} />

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
        <WalkFor row={walkRow} store={store} onClose={walk.close} restoreRef={restoreRef} />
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
  restoreRef,
}: {
  row: VariantRow;
  store: DemoStore;
  onClose: () => void;
  restoreRef: React.RefObject<HTMLElement | null>;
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
    />
  );
}
