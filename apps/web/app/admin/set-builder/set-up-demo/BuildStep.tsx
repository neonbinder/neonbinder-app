import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { liveSearchParams, noteSearchWrite } from "@/components/SetSelector/live-search-params";
import NeonButton from "@/components/modules/NeonButton";
import { LiveLine, RunGlyph, SleeveStrip, type RunLineKind } from "@/components/modules/RunLedger";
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

const KIND: Record<RowDisplay, RunLineKind> = {
  queued: "waiting",
  building: "building",
  done: "built",
  held: "unfinished",
  matching: "blocked",
  tidy: "blocked",
  failed: "failed",
};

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
  const headingId = useId();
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
  const total = BUILD_ROWS.length;
  const doneCount = BUILD_ROWS.filter((r) => display(r) === "done").length;
  const needsYou = BUILD_ROWS.filter((r) => ["matching", "tidy", "failed"].includes(display(r)));
  const finished = doneCount === total;
  const heading = finished
    ? `Built ${total} of ${total}`
    : `Building ${doneCount} of ${total}${needsYou.length > 0 ? ` · ${needsYou.length} need you` : ""}`;

  const focusFirstAction = () => {
    const first = needsYou[0];
    if (first) actionRefs.current.get(first.id)?.focus();
  };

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

  const setRef = (id: string) => (el: HTMLButtonElement | null) => {
    actionRefs.current.set(id, el);
  };

  return (
    <div className="space-y-4">
      <h2 tabIndex={-1} className="w-fit rounded-sm text-lg font-semibold text-ink focus-outline">
        Build
      </h2>
      <section
        aria-labelledby={headingId}
        className="rounded-md border border-notice-info-rule bg-notice-info-bg p-3 text-sm text-notice-info-ink shadow-offset"
      >
        <p id={headingId} className="font-semibold tabular-nums">
          {finished ? heading : `Building ${doneCount} of ${total}`}
          {needsYou.length > 0 && (
            <>
              {" · "}
              <button
                type="button"
                onClick={focusFirstAction}
                className="rounded font-semibold underline decoration-dotted underline-offset-2 hover:decoration-solid focus-outline"
              >
                {`${needsYou.length} need you`}
              </button>
            </>
          )}
        </p>
        <SleeveStrip
          items={BUILD_ROWS.map((row) => ({
            key: row.id,
            kind: KIND[display(row)],
            title: `${row.name}: ${statusText(row, display(row))}`,
          }))}
        />
        <ul aria-label="Build results" className="mt-3 space-y-0.5 text-xs">
          {BUILD_ROWS.map((row) => {
            const status = display(row);
            const stored = store.get(optionId(row.id));
            const indented = stored?.level === "parallel" || row.kind === "baseParallel";
            return (
              <li key={row.id} className="leading-5">
                <div className="flex flex-wrap items-start gap-x-1.5 gap-y-1 py-0.5">
                  <RunGlyph kind={KIND[status]} />
                  <span className={`min-w-0 flex-1 break-words ${indented ? "pl-3" : ""}`}>
                    <span className="font-semibold">{row.name}</span>
                    {": "}
                    {statusText(row, status)}
                  </span>
                  {status === "matching" && (
                    <NeonButton
                      ref={setRef(row.id)}
                      variant="secondary"
                      outline
                      size="1"
                      aria-label={`Match Cards for ${row.name}`}
                      onClick={() => setMatching(row.id)}
                    >
                      Match Cards
                    </NeonButton>
                  )}
                  {status === "tidy" && (
                    <NeonButton
                      ref={setRef(row.id)}
                      variant="secondary"
                      outline
                      size="1"
                      aria-label={`Tidy Up ${row.name}: ${cardsLeftText(setUp.tidyCount(row.id))}`}
                      onClick={() => openTidy(row.id)}
                    >
                      {`Tidy Up (${setUp.tidyCount(row.id)})`}
                    </NeonButton>
                  )}
                  {status === "failed" && (
                    <NeonButton
                      ref={setRef(row.id)}
                      variant="secondary"
                      outline
                      size="1"
                      aria-label={`Try again for ${row.name}`}
                      onClick={() => setUp.retryRow(row.id)}
                    >
                      Try again
                    </NeonButton>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
        <LiveLine text={heading} />
      </section>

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
        reason={needsYou.length > 0 ? `${needsYou.length} still ${needsYou.length === 1 ? "needs" : "need"} you.` : "Still building."}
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
