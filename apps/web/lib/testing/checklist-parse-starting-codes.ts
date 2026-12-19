/**
 * NEO-915 — the published-checklist parser takes the staff codes in force as a
 * required option (`PublishedChecklistOptions.staffCodes`), so a file is never
 * parsed with a list nobody chose. Almost every parser test is about something
 * else and reads with the starting codes (`STARTING_STAFF_CODE_SET`); these
 * wrappers say so once instead of in every call. A test that is about the
 * codes passes its own set, and the wrappers use it.
 */

import { STARTING_STAFF_CODE_SET } from "@/lib/cards/staff-code-tokens";
import {
  parsePublishedChecklist as parse,
  parsePublishedChecklistCells as parseCells,
  type PublishedChecklistOptions,
} from "@/lib/checklists/parse-published-checklist";
import {
  parseChecklistInput as parseInput,
  readChecklistSections as readSections,
} from "@/lib/checklists/read-checklist-file";

type Options = Omit<PublishedChecklistOptions, "staffCodes"> & Partial<Pick<PublishedChecklistOptions, "staffCodes">>;
type SectionOptions = Omit<Options, "mode">;

const withCodes = <O extends Options>(options: O | undefined) => ({
  staffCodes: STARTING_STAFF_CODE_SET,
  ...options,
});

export const parsePublishedChecklist = (text: string, options?: Options) =>
  parse(text, withCodes(options));

export const parsePublishedChecklistCells = (
  input: Parameters<typeof parseCells>[0],
  options?: Options,
) => parseCells(input, withCodes(options));

export const parseChecklistInput = (input: Parameters<typeof parseInput>[0], options?: Options) =>
  parseInput(input, withCodes(options));

export const readChecklistSections = (input: Parameters<typeof readSections>[0], options?: SectionOptions) =>
  readSections(input, withCodes(options));
