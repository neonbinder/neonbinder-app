/**
 * NEO-800 — what a catalog row's variant IS, in words: its kind, its own name
 * and the insert above it. The core of the collection's `toVariantRef`
 * (`app/collection/final/data/convexStore.ts`), pulled out so the buyer's
 * packing list reads the server's raw words the same way the signed-in
 * screens do. Pure and browser-safe; ids and drill paths stay with the caller.
 */

/** Mirrors `VariantKind` in `app/collection/final/data/types.ts`. */
export type VariantWordsKind = "base" | "insert" | "parallel" | "other";

export interface VariantWordsInput {
  /** The row's level in the selector tree. */
  level: "sport" | "year" | "manufacturer" | "setName" | "variantType" | "insert" | "parallel";
  /** The kind of the row's variant type (`convex/variantRole.ts`); null when none. */
  kind: "base" | "insert" | "parallel" | null | undefined;
  name: string;
  /** The insert a sub-parallel sits under; null otherwise. */
  insertName: string | null;
}

export interface VariantWords {
  kind: VariantWordsKind;
  /** The insert or parallel's name ("Pennant Flyers"); null for Base. */
  name: string | null;
  /** A sub-parallel's insert; else null. */
  insertName: string | null;
}

export function variantWords(raw: VariantWordsInput): VariantWords {
  const typeKind = raw.kind;
  if (raw.level === "variantType") {
    const kind: VariantWordsKind = typeKind === "base" ? "base" : (typeKind ?? "other");
    return { kind, name: kind === "base" ? null : raw.name, insertName: null };
  }
  if (raw.level === "parallel") {
    return { kind: "parallel", name: raw.name, insertName: raw.insertName };
  }
  const kind: VariantWordsKind = typeKind === "parallel" ? "parallel" : typeKind === "insert" ? "insert" : "other";
  return { kind, name: raw.name, insertName: null };
}
