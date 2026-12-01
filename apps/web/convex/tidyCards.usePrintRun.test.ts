/**
 * NEO-710 — `tidyCards.usePrintRun`: the Print run tile's one action. It takes
 * no value from the client; the server reads the card's home row's
 * `features.defaultPrintRun`, sets the card's run to it, drops raw run tokens
 * that disagree, refreshes an unedited description and leaves the title alone.
 */

import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import type { Doc, Id } from "./_generated/dataModel";
import { drainScheduled } from "../lib/testing/drain-scheduled";

const modules = (
  import.meta as unknown as {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("./**/*.*s");

const NOW = 1_700_000_000_000;
const ADMIN = { subject: "user_admin_usePrintRun", role: "admin" };
const MEMBER = { subject: "user_member_usePrintRun" };
type T = ReturnType<typeof convexTest>;

/** Baseball › 2024 › Topps › Chrome › Base, which holds the default when `run` is given. */
async function seedBase(t: T, run?: string): Promise<Id<"selectorOptions">> {
  return t.run(async (ctx) => {
    const row = (
      level: Doc<"selectorOptions">["level"],
      value: string,
      parentId?: Id<"selectorOptions">,
      features?: Record<string, string>,
    ) =>
      ctx.db.insert("selectorOptions", {
        level,
        value,
        ...(parentId ? { parentId } : {}),
        ...(features ? { features } : {}),
        platformData: {},
        children: [],
        lastUpdated: NOW,
      });
    const sport = await row("sport", "Baseball");
    const year = await row("year", "2024", sport);
    const brand = await row("manufacturer", "Topps", year);
    const set = await row("setName", "Chrome", brand);
    return row("variantType", "Base", set, run ? { defaultPrintRun: run } : undefined);
  });
}

const addCard = (t: T, selectorOptionId: Id<"selectorOptions">) =>
  t.withIdentity(ADMIN).mutation(api.selectorOptions.addCustomCard, {
    selectorOptionId,
    cardNumber: "7",
    cardName: "Hand Added",
  });

const readCard = (t: T, id: Id<"cardChecklist">) => t.run((ctx) => ctx.db.get(id));

const use = (t: T, cardId: Id<"cardChecklist">) =>
  t.withIdentity(ADMIN).mutation(api.tidyCards.usePrintRun, { cardId });

describe("tidyCards.usePrintRun", () => {
  test("refuses a caller who is not an admin", async () => {
    const t = convexTest(schema, modules);
    const base = await seedBase(t, "99");
    const id = await addCard(t, base);
    await expect(
      t.withIdentity(MEMBER).mutation(api.tidyCards.usePrintRun, { cardId: id }),
    ).rejects.toThrow();
    await drainScheduled(t);
  });

  test("refuses when the row has no default Print run", async () => {
    const t = convexTest(schema, modules);
    const base = await seedBase(t);
    const id = await addCard(t, base);
    await t.run((ctx) => ctx.db.patch(id, { printRun: 50 }));
    await expect(use(t, id)).rejects.toThrow(/no Print run/);
    expect((await readCard(t, id))?.printRun).toBe(50);
    await drainScheduled(t);
  });

  test("writes the row's run, drops disagreeing raw tokens and keeps every other chip", async () => {
    const t = convexTest(schema, modules);
    const base = await seedBase(t, "99");
    const id = await addCard(t, base);
    await t.run((ctx) =>
      ctx.db.patch(id, { printRun: 50, attributes: ["RC", "NUM", "SN25", "SN99", "AU"] }),
    );
    await use(t, id);
    const card = await readCard(t, id);
    expect(card?.printRun).toBe(99);
    // SN25 disagreed and is dropped; SN99 agrees and stays; the rest are untouched.
    expect(card?.attributes).toEqual(["RC", "NUM", "SN99", "AU"]);
    await drainScheduled(t);
  });

  test("a raw token alone: the card's run is already the row's, only the token goes", async () => {
    const t = convexTest(schema, modules);
    const base = await seedBase(t, "99");
    const id = await addCard(t, base);
    await t.run((ctx) => ctx.db.patch(id, { attributes: ["SN25"] }));
    expect((await readCard(t, id))?.printRun).toBe(99);
    await use(t, id);
    expect((await readCard(t, id))?.attributes).toEqual([]);
    await drainScheduled(t);
  });

  test("leaves the title alone and refreshes an unedited description", async () => {
    const t = convexTest(schema, modules);
    const base = await seedBase(t, "99");
    const id = await addCard(t, base);
    const born = await readCard(t, id);
    expect(born?.listingTitle).toContain("/99");
    // The card was typed /50 by hand; its generated description follows it.
    await asAdminUpdate(t, id, 50);
    const edited = await readCard(t, id);
    expect(edited?.printRun).toBe(50);
    expect(edited?.listingDescription).toContain("50");
    const titleBefore = edited?.listingTitle;
    await use(t, id);
    const after = await readCard(t, id);
    expect(after?.printRun).toBe(99);
    expect(after?.listingTitle).toBe(titleBefore);
    expect(after?.listingDescription).toContain("99");
    expect(after?.listingDescription).not.toContain("50");
    await drainScheduled(t);
  });

  test("does not touch a description an operator wrote", async () => {
    const t = convexTest(schema, modules);
    const base = await seedBase(t, "99");
    const id = await addCard(t, base);
    await t.run((ctx) =>
      ctx.db.patch(id, { printRun: 50, listingDescription: "My own words about this card." }),
    );
    await use(t, id);
    const card = await readCard(t, id);
    expect(card?.printRun).toBe(99);
    expect(card?.listingDescription).toBe("My own words about this card.");
    await drainScheduled(t);
  });

  test("writes nothing when the card already reads as the row's run", async () => {
    const t = convexTest(schema, modules);
    const base = await seedBase(t, "99");
    const id = await addCard(t, base);
    await drainScheduled(t);
    const before = await readCard(t, id);
    await use(t, id);
    expect(await readCard(t, id)).toEqual(before);
    await drainScheduled(t);
  });

  test("schedules the row's derived-run refresh", async () => {
    const t = convexTest(schema, modules);
    const base = await seedBase(t, "99");
    const id = await addCard(t, base);
    await t.run((ctx) => ctx.db.patch(id, { printRun: 50 }));
    await drainScheduled(t);
    await use(t, id);
    const pending = await t.run(async (ctx) =>
      (await ctx.db.system.query("_scheduled_functions").collect()).filter(
        (j) => j.name.includes("refreshVariantPrintRun") && j.state.kind === "pending",
      ),
    );
    expect(pending).toHaveLength(1);
    await drainScheduled(t);
    expect((await t.run((ctx) => ctx.db.get(base)))?.printRun).toBe(99);
  });
});

function asAdminUpdate(t: T, id: Id<"cardChecklist">, printRun: number) {
  return t.withIdentity(ADMIN).mutation(api.selectorOptions.updateCard, { id, printRun });
}
