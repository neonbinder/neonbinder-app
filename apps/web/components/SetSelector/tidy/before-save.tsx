import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";

/**
 * NEO-657 — what a tile still has to write when the operator presses Save &
 * next.
 *
 * Most tiles save the moment they are answered, and the server's own defaults
 * ride on `markReviewed`. A form the operator has left open with something
 * addable in it (the new player's prefilled "+ Add stint") is the exception:
 * the walk asks each registered hook to write first, and moves on only when
 * every one reports it went through. A hook that returns false holds the card
 * (the walk says "Didn't save, try again"). A hook that wrote a stint to a
 * player says so (`wrote(playerId)`), so the walk does not also write its own
 * default stint for that player's career gap on top of what the form held.
 *
 * Outside a walk (a tile rendered alone) this is a no-op.
 */
export type BeforeSave = (wrote: (playerId: string) => void) => Promise<boolean>;

export type BeforeSaveRegistry = {
  register: (hook: BeforeSave) => () => void;
  /** NEO-839: take a hold on Save & next (see `useWalkHold`); the walk provides it. */
  hold?: () => () => void;
};

const BeforeSaveContext = createContext<BeforeSaveRegistry | null>(null);

export const BeforeSaveProvider = BeforeSaveContext.Provider;

/**
 * The walk's end: a registry, and the call that runs what is registered, in
 * order. `run(wrote)` adds each player a hook wrote to into `wrote`.
 */
export function createBeforeSaveRegistry(): {
  registry: BeforeSaveRegistry;
  run: (wrote?: Set<string>) => Promise<boolean>;
} {
  const hooks = new Set<BeforeSave>();
  return {
    registry: {
      register: (hook) => {
        hooks.add(hook);
        return () => {
          hooks.delete(hook);
        };
      },
    },
    run: async (wrote) => {
      for (const hook of [...hooks]) {
        if (!(await hook((playerId) => wrote?.add(playerId)))) return false;
      }
      return true;
    },
  };
}

/** Register `hook` while `active`; it is read through a ref, so keep it fresh freely. */
export function useBeforeSave(active: boolean, hook: BeforeSave): void {
  const registry = useContext(BeforeSaveContext);
  const hookRef = useRef(hook);
  useEffect(() => {
    hookRef.current = hook;
  });
  useEffect(() => {
    if (!active || !registry) return;
    return registry.register((wrote) => hookRef.current(wrote));
  }, [active, registry]);
}

/**
 * NEO-839 — a tile holding Save & next for something the attention items cannot
 * see.
 *
 * Attention reads only what is STORED. The title box can hold a title over 80
 * that was never stored (Regenerate after a long rename, a typed edit, a set
 * name being tried), and Save & next must not move on and drop it. A tile
 * `hold`s while that is so; the walk counts every live hold as one more thing
 * "to fix before this card can save", beside the attention items, and releases
 * it when the tile lets go or unmounts (a card change). Local state only,
 * nothing stored. Outside a walk (a tile rendered alone) this is a no-op.
 *
 * The walk's end: the `hold` it hands the tiles through the registry, and how
 * many holds are live.
 */
export function useWalkHolds(): {
  hold: () => () => void;
  count: number;
} {
  const [count, setCount] = useState(0);
  const hold = useCallback(() => {
    setCount((n) => n + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      setCount((n) => n - 1);
    };
  }, []);
  return { hold, count };
}

/**
 * Hold the walk's Save & next while `active`. Taken in a layout effect, so the
 * commit that makes the tile pink also holds the button: no frame has one
 * without the other.
 */
export function useWalkHold(active: boolean): void {
  const hold = useContext(BeforeSaveContext)?.hold;
  useLayoutEffect(() => {
    if (!active || !hold) return;
    return hold();
  }, [active, hold]);
}
