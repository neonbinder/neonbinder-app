/**
 * NEO-973 — the `takeDown` argument every gated mutation takes: the platforms
 * whose listings the collector has confirmed may come down. A write that would
 * take a live listing down on any other is refused `LISTING_COMES_DOWN`
 * (`lib/listingTakeDown`), and nothing is saved. In its own module so a
 * function file can use it at load without an import cycle.
 */
import { v } from "convex/values";
import { listingPlatformValidator } from "../schema";

export const takeDownArg = v.optional(v.array(listingPlatformValidator));
