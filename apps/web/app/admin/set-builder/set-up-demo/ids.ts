import type { Id } from "@/convex/_generated/dataModel";

/** Ids the demo's rows carry. Kept apart so the fixtures can use them without importing the store. */

export type OptionId = Id<"selectorOptions">;

export const IDS = {
  sport: "so_sport" as OptionId,
  year: "so_year" as OptionId,
  manufacturer: "so_manufacturer" as OptionId,
  set: "so_set" as OptionId,
  base: "so_base" as OptionId,
  insertsType: "so_vt_inserts" as OptionId,
  parallelsType: "so_vt_parallels" as OptionId,
};

export const optionId = (rowId: string): OptionId => `so_${rowId}` as OptionId;
export const rowIdOf = (id: string): string => id.replace(/^so_/, "");
