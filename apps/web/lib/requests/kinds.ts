/**
 * NEO-720 — the registry of request kinds. Env-free, keyed on `RequestKind`,
 * so a kind added to the type and not here fails typecheck. A later kind is a
 * literal in the schema, a member of `requestValidator`, an entry here and a
 * panel on each side.
 */

import type { RequestChip, RequestKind, RequestResolution } from "./types";

export interface RequestKindInfo {
  /** The kind in words, for a heading or an audit line ("Sync report"). */
  label: string;
  /** The kind chip this kind sits under (several kinds can share one). */
  chip: RequestChip;
  /** Resolutions a close of this kind can carry. */
  resolutions: readonly RequestResolution[];
  /**
   * The resolutions the crew's thread can apply directly (`crewClose`). The
   * others change data (an approval moves the collector's copies onto an NB
   * card) and go through that kind's own review.
   */
  threadResolutions: readonly RequestResolution[];
  /** Resolutions that need a note: the collector reads why. */
  noteRequired: readonly RequestResolution[];
}

export const REQUEST_KINDS: Record<RequestKind, RequestKindInfo> = {
  sync: {
    label: "Sync report",
    chip: "listings",
    resolutions: ["fixed", "notABug"],
    threadResolutions: ["fixed", "notABug"],
    noteRequired: ["notABug"],
  },
  card: {
    label: "Card request",
    chip: "catalog",
    resolutions: ["added", "declined"],
    threadResolutions: [],
    noteRequired: [],
  },
  set: {
    label: "Set request",
    chip: "catalog",
    resolutions: ["added", "declined"],
    threadResolutions: [],
    noteRequired: [],
  },
  // NEO-381 — a collector's suggested stock photo for a catalog card.
  // Approve and decline go through `catalogPhotos.approve`/`decline` (they
  // move or delete files), never the thread's close.
  photo: {
    label: "Photo suggestion",
    chip: "catalog",
    resolutions: ["added", "declined"],
    threadResolutions: [],
    noteRequired: [],
  },
};

/** The kinds in a stable order (the registry's key order). */
export const REQUEST_KIND_LIST = Object.keys(REQUEST_KINDS) as RequestKind[];

/** The kind chips, in the order the list shows them, with the word on each. */
export const REQUEST_CHIPS: { id: RequestChip; word: string }[] = [
  { id: "listings", word: "Sync reports" },
  { id: "catalog", word: "Cards & sets" },
];

/** The kinds under one chip. */
export function kindsOfChip(chip: RequestChip): RequestKind[] {
  return REQUEST_KIND_LIST.filter((k) => REQUEST_KINDS[k].chip === chip);
}

/** The word on a closed request's pill and in the thread's close line. */
export const RESOLUTION_WORDS: Record<RequestResolution, string> = {
  fixed: "Fixed",
  notABug: "Not a bug",
  added: "Added",
  declined: "Declined",
};

/** The pill on a request closed with no resolution (the collector closed it). */
export const CLOSED_WORD = "Closed";

/** Whether `resolution` is one this kind can close with. */
export function kindAllows(kind: RequestKind, resolution: RequestResolution): boolean {
  return REQUEST_KINDS[kind].resolutions.includes(resolution);
}
