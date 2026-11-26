import { useMemo, useState, type ReactNode } from "react";
import { CheckIcon, ClockIcon, ExclamationTriangleIcon } from "@heroicons/react/24/outline";
import NeonButton from "@/components/modules/NeonButton";
import CardPairingModal, { type PairingCard } from "@/components/SetSelector/CardPairingModal";
import { MATCH_SEEDS, ROWS, ROW_BY_ID, SET_TITLE, type PairCardSeed } from "./fixture";
import { fromFetchLine } from "./FetchStep";
import type { SetUp, StepKey } from "./state";
import TidyStandIn from "./TidyStandIn";
import { OpensLine, Panel, Pill, plural } from "./ui";

/**
 * Step 7: what is waiting on the admin, in the order it has to be done: Match
 * Cards for each parked variant type (Base first), then one Tidy Up across the
 * set. Match Cards is the real CardPairingModal with hard-coded cards; Tidy Up
 * is a stand-in for the tidy walk. A held parallel needs nothing here: it
 * starts on its own once its parent's pink cards are cleared.
 */

function cardsFor(rowId: string) {
  const row = ROW_BY_ID.get(rowId)!;
  const seeds = MATCH_SEEDS[rowId] ?? [];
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
      .map((s) => ({ card: both(s), confidence: s.confidence ?? 1 })),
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

function ItemShell({
  state,
  title,
  detail,
  action,
}: {
  state: "waiting" | "ready" | "done";
  title: string;
  detail: string;
  action?: ReactNode;
}) {
  const Icon = state === "done" ? CheckIcon : state === "ready" ? ExclamationTriangleIcon : ClockIcon;
  const tone =
    state === "done" ? "text-neon-green-text" : state === "ready" ? "text-notice-warn-ink" : "text-notice-info-ink";
  return (
    <li className="flex flex-wrap items-start gap-3 rounded-md border border-rule p-3">
      <Icon aria-hidden="true" className={`mt-0.5 h-5 w-5 shrink-0 ${tone}`} />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold text-ink wrap-anywhere">{title}</p>
        <p className="text-sm text-ink-2 wrap-anywhere">{detail}</p>
      </div>
      {action}
    </li>
  );
}

export default function NeedsYouStep({
  setUp,
  onGoToStep,
}: {
  setUp: SetUp;
  onGoToStep: (step: StepKey) => void;
}) {
  const [matching, setMatching] = useState<string | null>(null);
  const [tidying, setTidying] = useState(false);
  const pairing = useMemo(() => (matching ? cardsFor(matching) : null), [matching]);
  const heldCount = ROWS.filter((r) => setUp.displayStatus(r.id) === "held").length;
  const queuedParallels = ROWS.filter((r) => r.parentId && setUp.displayStatus(r.id) === "queued").length;

  if (!setUp.run.started) {
    return (
      <div className="space-y-4">
        <OpensLine screen="Match Cards and Tidy Up" />
        <Panel id="set-up-needs-heading" title="Needs you">
          <p className="text-sm text-ink-2">Nothing needs you yet. Go from Review and go starts the build.</p>
          <div className="mt-3">
            <NeonButton variant="secondary" outline onClick={() => onGoToStep("review")}>
              Open Review and go
            </NeonButton>
          </div>
        </Panel>
      </div>
    );
  }

  const parkedRows = setUp.parked.map((id) => ROW_BY_ID.get(id)!);
  const tidyDone = setUp.run.tidied;

  return (
    <div className="space-y-4">
      <OpensLine screen="Match Cards and Tidy Up" />
      <Panel
        id="set-up-needs-heading"
        title="Needs you"
        aside={
          setUp.needsYouCount === 0 ? (
            <Pill tone="success">Nothing waiting on you</Pill>
          ) : (
            <Pill tone="warn">{`${setUp.needsYouCount} to do`}</Pill>
          )
        }
      >
        <ol aria-label="Things waiting on you, in order" className="space-y-2">
          {parkedRows.map((row) => {
            const status = setUp.displayStatus(row.id);
            const state = status === "needs-matching" ? "ready" : status === "done" ? "done" : "waiting";
            return (
              <ItemShell
                key={row.id}
                state={state}
                title={`Match Cards: ${row.name}`}
                detail={
                  status === "needs-matching"
                    ? `The sources number some of these cards differently. Opens from the stored BSC fetch at ${setUp.fetchTime}.`
                    : status === "done"
                      ? "Matched and built."
                      : status === "building"
                        ? "Building…"
                        : "Waiting for the build to reach it."
                }
                action={
                  status === "needs-matching" ? (
                    <NeonButton
                      variant="primary"
                      aria-label={`Match Cards for ${row.name}`}
                      onClick={() => setMatching(row.id)}
                    >
                      Match Cards
                    </NeonButton>
                  ) : undefined
                }
              />
            );
          })}
          <ItemShell
            state={tidyDone || (setUp.pinkTotal === 0 && setUp.tidyReady) ? "done" : setUp.tidyReady ? "ready" : "waiting"}
            title={tidyDone ? "Tidy Up: done" : `Tidy Up ${plural(setUp.pinkTotal, "pink card")}`}
            detail={
              tidyDone
                ? "Every pink card is cleared."
                : setUp.tidyReady
                  ? "Across the whole set, in one walk."
                  : "After the matching, so every pink card is counted."
            }
            action={
              !tidyDone && setUp.pinkTotal > 0 ? (
                <NeonButton
                  variant="primary"
                  disabled={!setUp.tidyReady}
                  aria-label={`Tidy Up ${plural(setUp.pinkTotal, "pink card")}`}
                  onClick={() => setTidying(true)}
                >
                  Tidy Up
                </NeonButton>
              ) : undefined
            }
          />
        </ol>
        {(heldCount > 0 || queuedParallels > 0) && (
          <p className="mt-3 text-sm text-ink-3">
            {plural(heldCount + queuedParallels, "parallel")} will start on their own once the pink cards under them
            are cleared.
          </p>
        )}
        {setUp.buildFinished && (
          <p role="status" className="mt-3 text-sm font-medium text-neon-green-text">
            {SET_TITLE} is built. Every variant type is done.
          </p>
        )}
      </Panel>

      {matching && pairing && (
        <CardPairingModal
          isOpen
          onClose={() => setMatching(null)}
          onConfirm={async () => {
            setUp.confirmMatch(matching);
            setMatching(null);
          }}
          setLabel={`${SET_TITLE} ${ROW_BY_ID.get(matching)!.name} (${fromFetchLine(setUp.fetchTime)})`}
          initialData={pairing}
          sources={["bsc", "sportlots"]}
        />
      )}
      {tidying && (
        <TidyStandIn count={setUp.pinkTotal} onClose={() => setTidying(false)} onSave={setUp.tidyUp} />
      )}
    </div>
  );
}
