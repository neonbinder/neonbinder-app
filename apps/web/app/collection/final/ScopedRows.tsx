import type { ReactNode } from "react";
import { useHomeName, useScopedName } from "./catalog/home";
import type { RowActions } from "./CardRows";
import { shortCardName } from "./data/labels";
import { useCollectionActions, useReadOnlyAll, useScope, useWants, wantToggle } from "./data/store";
import type { Container, Want } from "./data/types";
import { lineSummary } from "./lineItems";
import type { PageApi } from "./pageApi";

/**
 * What a row's controls do, built inside the page's scope so a Have files
 * into the scoped binder or box (`useCollectionActions` reads the scope) and
 * a Want is for it.
 */
export function ScopedRows({
  containers,
  openCard,
  run,
  children,
}: {
  containers: Container[] | undefined;
  openCard: PageApi["openCard"];
  run: PageApi["run"];
  children: (actions: RowActions) => ReactNode;
}) {
  const writes = useCollectionActions();
  const into = useHomeName();
  const scopedName = useScopedName();
  const scope = useScope();
  const readOnly = useReadOnlyAll();
  const wants = useWants();
  const actions: RowActions = {
    have: (card, homeId) => {
      // NEO-374 — All is a view: the row's Have is locked, this is the
      // backstop. A caller that names its home (a card request's "I have
      // it") still adds.
      if (readOnly && !homeId) return;
      const home = homeId ? (containers?.find((c) => c.id === homeId)?.name ?? into) : into;
      void run(
        () => (homeId ? writes.addHave(card, homeId) : writes.addHave(card)),
        () => `Added ${shortCardName(card)} to ${home}`,
      );
    },
    removeLine: (card, copy) => {
      void run(
        () => writes.removeCopy(copy),
        (r) =>
          `Removed ${shortCardName(card)}, ${lineSummary(r.removed, containers)}`,
      );
    },
    addAnother: (card) => openCard(card.id, { mode: "add", seed: card }),
    toggleWant: (card) => {
      const t = wantToggle(wants ?? NO_WANTS, card.id, scope);
      const name = shortCardName(card);
      const forScope = t.binderId && scopedName ? ` for ${scopedName}` : "";
      void run(
        () => writes.setWant(t.cardId, t.binderId, t.on),
        () =>
          t.on
            ? `${name} is on your Want List${forScope}`
            : `${name} is off your Want List`,
      );
    },
    toggleTrade: (card, copy) => {
      const on = !copy.upForTrade;
      const name = shortCardName(card);
      void run(
        () => writes.setTrade(copy, on),
        () =>
          on ? `${name} is up for trade` : `${name} is off the trade pile`,
      );
    },
    open: (card, copyId, list, edit) =>
      openCard(card.id, { copyId, list: list?.map((c) => c.id), seed: card, edit }),
  };
  return <>{children(actions)}</>;
}

const NO_WANTS: readonly Want[] = [];
