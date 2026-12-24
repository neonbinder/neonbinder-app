/**
 * NEO-942 (P3-B) — the actions an agent sends equal what a person does in the mounted dialog.
 *
 * Each case is one session. A person does it in the real dialog (clicks, then Confirm; `onConfirm`'s payload
 * is the dialog's answer). The agent sends the same gestures as handle-based actions, replayed through the
 * server's `replayActions` and `buildPairingResult`. The two payloads must be equal.
 */

import { describe, expect, test, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import CardPairingModal, { type PairingCard } from "./CardPairingModal";
import { serverSeed } from "../../convex/lib/matchCards/serverSeed";
import { buildPairingResult } from "../../convex/lib/matchCards/pairingConfirm";
import { candidateKey } from "../../convex/lib/matchCards/pairingReducer";
import {
  buildHandleBook,
  replayActions,
  type HandleBook,
  type ServerAction,
} from "../../convex/lib/matchCards/serverMatch";
import type { PairingInitialData, State } from "../../convex/lib/matchCards/pairingState";

const bscCard = (n: string, name: string): PairingCard => ({
  cardNumber: n,
  cardName: name,
  players: [name],
  platformData: { bsc: { ref: `bsc-${n}`, setId: "S-BSC" } },
  unmatched: "sl",
});
const slCard = (n: string, name: string): PairingCard => ({
  cardNumber: n,
  cardName: name,
  players: [name],
  platformData: { sportlots: { ref: `#${n} ${name}`, setId: "S-SL" } },
  unmatched: "bsc",
});
const pairedCard = (n: string, name: string): PairingCard => ({
  cardNumber: n,
  cardName: name,
  players: [name],
  platformData: {
    bsc: { ref: `bsc-${n}`, setId: "S-BSC" },
    sportlots: { ref: `#${n} ${name}`, setId: "S-SL" },
  },
});

const initialData: PairingInitialData = {
  autoMatched: [{ card: pairedCard("1", "Griffey"), confidence: 0.78, pairedBy: "name" }],
  unmatchedBsc: [bscCard("21", "Barry Bonds"), bscCard("5", "Ozzie Smith")],
  unmatchedSl: [slCard("A9", "Wade Boggs"), slCard("A5", "Ozzie Smith")],
};
const sources = ["bsc", "sportlots"] as const;

const LEAF = "leaf_replay";
const BATCH = "batch_replay";

type Session = {
  name: string;
  person: () => void;
  agent: (book: HandleBook, s0: State) => ServerAction[];
};

const cardHandle = (book: HandleBook, s0: State, n: string) => {
  const all = [...s0.unmatchedBsc, ...s0.unmatchedSl, ...s0.matched.map((m) => m.card)];
  return book.cardHandle(candidateKey(all.find((c) => c.cardNumber === n)!));
};

const SESSIONS: Session[] = [
  {
    name: "keep one BSC-only card",
    person: () => fireEvent.click(screen.getByLabelText("Keep #21 Barry Bonds as BSC-only")),
    agent: (b, s0) => [{ type: "KEEP", side: "bsc", card: cardHandle(b, s0, "21") }],
  },
  {
    name: "keep all of both columns",
    person: () => {
      fireEvent.click(screen.getByLabelText("Keep all BSC-only cards"));
      fireEvent.click(screen.getByLabelText("Keep all SportLots-only cards"));
    },
    agent: () => [
      { type: "KEEP_ALL", side: "bsc" },
      { type: "KEEP_ALL", side: "sl" },
    ],
  },
  {
    name: "link two cards by hand",
    person: () => {
      fireEvent.click(screen.getByLabelText("Select BSC card #5 Ozzie Smith"));
      fireEvent.click(screen.getByLabelText("Link selected BSC card to #A5 Ozzie Smith"));
    },
    agent: (b, s0) => [{ type: "LINK", bsc: cardHandle(b, s0, "5"), sl: cardHandle(b, s0, "A5") }],
  },
  {
    name: "unlink a pair and keep what is left",
    person: () => {
      const expand = screen.queryByLabelText(/^Expand matched cards/);
      if (expand) fireEvent.click(expand);
      fireEvent.click(screen.getByLabelText("Unlink #1 Griffey"));
      fireEvent.click(screen.getByLabelText("Keep #1 Griffey as BSC-only"));
    },
    agent: (b, s0) => [
      { type: "UNLINK", pair: cardHandle(b, s0, "1") },
      { type: "KEEP", side: "bsc", card: cardHandle(b, s0, "1") },
    ],
  },
];

describe("an agent's actions equal what the mounted dialog confirms", () => {
  test.each(SESSIONS)("$name", async ({ person, agent }) => {
    const onConfirm = vi.fn().mockResolvedValue(undefined);
    render(
      <CardPairingModal
        isOpen
        onClose={vi.fn()}
        onConfirm={onConfirm}
        sources={[...sources]}
        streamSettled
        initialData={initialData}
      />,
    );
    person();
    fireEvent.click(screen.getByLabelText("Confirm card matches"));
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1));
    const fromDialog = onConfirm.mock.calls[0][0];

    const s0 = serverSeed(initialData, { tags: undefined, checklistSource: false });
    const book = await buildHandleBook(s0, LEAF, BATCH);
    const replayed = replayActions(s0, book, agent(book, s0));
    if (!replayed.ok) throw new Error(`refused at ${replayed.at}: ${replayed.reason}`);
    const outcome = await buildPairingResult(replayed.state, {});
    expect(outcome).toEqual({ ok: true, result: fromDialog });
  });
});
