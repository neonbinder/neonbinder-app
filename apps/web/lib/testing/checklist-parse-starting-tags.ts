/**
 * NEO-915 — the published-checklist parser takes the tags a name's end may hold
 * as a required option (`PublishedChecklistOptions.nameTags`), so a file is never
 * parsed with a list nobody chose. Almost every parser test is about something
 * else and reads with the starting tags (`STARTING_NAME_TAGS`); these wrappers
 * say so once instead of in every call. A test that is about the tags passes its
 * own set, and the wrappers use it.
 */

import { STARTING_NAME_TAGS } from "@/lib/cards/staff-code-tokens";
import {
  parsePublishedChecklist as parse,
  parsePublishedChecklistCells as parseCells,
  type PublishedChecklistOptions,
} from "@/lib/checklists/parse-published-checklist";
import {
  parseChecklistInput as parseInput,
  readChecklistSections as readSections,
} from "@/lib/checklists/read-checklist-file";

type Options = Omit<PublishedChecklistOptions, "nameTags"> & Partial<Pick<PublishedChecklistOptions, "nameTags">>;
type SectionOptions = Omit<Options, "mode">;

const withTags = <O extends Options>(options: O | undefined) => ({
  nameTags: STARTING_NAME_TAGS,
  ...options,
});

export const parsePublishedChecklist = (text: string, options?: Options) =>
  parse(text, withTags(options));

export const parsePublishedChecklistCells = (
  input: Parameters<typeof parseCells>[0],
  options?: Options,
) => parseCells(input, withTags(options));

export const parseChecklistInput = (input: Parameters<typeof parseInput>[0], options?: Options) =>
  parseInput(input, withTags(options));

export const readChecklistSections = (input: Parameters<typeof readSections>[0], options?: SectionOptions) =>
  readSections(input, withTags(options));
