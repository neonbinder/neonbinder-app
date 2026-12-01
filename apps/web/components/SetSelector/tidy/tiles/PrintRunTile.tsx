import { useMutation } from "convex/react";
import { api } from "../../../../convex/_generated/api";
import NeonButton from "../../../modules/NeonButton";
import { useAnswered } from "../answered";
import { useTidyWrite } from "../parts/tidy-write";
import TidyTile from "../TidyTile";
import type { TidyTileProps } from "../tile-types";

/**
 * NEO-710 — "Print run".
 *
 * Blue, never pink (Jason): the card keeps its own run, and the tile only says
 * the set and the card disagree. A card that truly differs from its row (a 1/1
 * in a /99 parallel) must be able to stay, so nothing here blocks Save & next,
 * listing or the parallel build. Read live from the data (`printRun` item of
 * `deriveCardAttention`), never stored: the tile is gone the moment the two
 * agree, wherever that was written.
 *
 * One action, "Use /N", sets this card to the row's Print run through
 * `tidyCards.usePrintRun`. The call carries only the card: the server reads the
 * row's run itself. Keeping the card's run is not a write, so there is no
 * button for it; Save & next simply moves on. No Apply to all (bulk writes are
 * NEO-688).
 */
const run = (n: number) => `/${n}`;

/** "/50", "/50 and /75", "/50, /75 and /99". */
function listRuns(runs: readonly number[]): string {
  const words = runs.map(run);
  if (words.length <= 1) return words[0] ?? "";
  return `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}

export default function PrintRunTile({ row, attention }: TidyTileProps) {
  const item = attention.items.find((i) => i.kind === "printRun");
  const applyRowRun = useMutation(api.tidyCards.usePrintRun);
  const write = useTidyWrite();
  const answered = useAnswered();

  if (!item || item.kind !== "printRun") return null;

  const saveRun = async () => {
    const ok = await write.run(() => applyRowRun({ cardId: row._id }), "Didn't save, try again.");
    if (ok) answered(`Print run set to ${run(item.set)}.`);
  };

  return (
    <TidyTile heading="Print run" level="check">
      <p className="text-sm text-ink-2">
        The set says {run(item.set)}. This card says {listRuns(item.card)}.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <NeonButton
          type="button"
          variant="secondary"
          outline
          size="1"
          aria-disabled={write.busy || undefined}
          onClick={() => {
            if (write.busy) return;
            void saveRun();
          }}
        >
          {`Use ${run(item.set)}`}
        </NeonButton>
      </div>
      <p role="alert" className="text-xs text-neon-pink-text empty:hidden">
        {write.error}
      </p>
    </TidyTile>
  );
}
