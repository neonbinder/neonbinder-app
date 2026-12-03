/**
 * NEO-729 — the listing drain builds a PARALLEL leaf's BSC scope without its
 * insert ancestors, as the parallel's checklist build does
 * (`planParallelSides`), so the request a parallel lists under is the one its
 * cards were built from. An insert leaf is unchanged.
 *
 * `variantSyncInput` is an internal query with no network and no credentials,
 * so this reads the `requests` it hands the drain, off real rows.
 */
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import schema from "./schema";

const modules = (
  import.meta as unknown as {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("./**/*.*s");

type T = ReturnType<typeof convexTest>;
type RowId = Id<"selectorOptions">;
type Row = Doc<"selectorOptions">;

async function insertRow(
  t: T,
  fields: Partial<Row> & { level: Row["level"]; value: string },
): Promise<RowId> {
  return t.run(async (ctx) =>
    ctx.db.insert("selectorOptions", {
      platformData: {},
      children: [],
      lastUpdated: 1,
      ...fields,
    } as Omit<Row, "_id" | "_creationTime">),
  );
}

const MOVED = {
  platformData: { bsc: { b0: "anime-kanji", b1: "parallel" } },
  platformFacets: { bsc: { b0: "variantName", b1: "variant" } } as Row["platformFacets"],
};

async function seed(t: T) {
  const sport = await insertRow(t, {
    level: "sport",
    value: "Baseball",
    platformData: { bsc: { b0: "baseball" } },
  });
  const year = await insertRow(t, {
    level: "year",
    value: "2024",
    parentId: sport,
    platformData: { bsc: { b0: "2024" } },
  });
  const set = await insertRow(t, {
    level: "setName",
    value: "Bowman",
    parentId: year,
    platformData: { bsc: { b0: "bowman" } },
  });
  const insertType = await insertRow(t, {
    level: "variantType",
    value: "Insert",
    parentId: set,
    platformData: { bsc: { b0: "insert" } },
    platformFacets: { bsc: { b0: "variant" } },
  });
  const moved = await insertRow(t, {
    level: "insert",
    value: "Anime Kanji",
    parentId: insertType,
    ...MOVED,
  });
  const ordinary = await insertRow(t, {
    level: "insert",
    value: "Chrome",
    parentId: insertType,
    platformData: { bsc: { b0: "chrome" } },
    platformFacets: { bsc: { b0: "variantName" } },
  });
  return { insertType, moved, ordinary };
}

const input = (t: T, variantId: RowId) =>
  t.query(internal.listingDrain.variantSyncInput, { ownerId: "owner_neo729", variantId });

describe("variantSyncInput — BSC scope per leaf (NEO-729)", () => {
  test("a BSC parallel filed as an insert lists under variant=parallel with its own variantName", async () => {
    const t = convexTest(schema, modules);
    const { moved } = await seed(t);

    const out = await input(t, moved);

    expect(out.kind).toBe("ok");
    if (out.kind !== "ok") return;
    expect(out.requests).toEqual([
      expect.objectContaining({ variant: ["parallel"], variantName: ["anime-kanji"] }),
    ]);
  });

  test("an ordinary insert is unchanged: variant=insert", async () => {
    const t = convexTest(schema, modules);
    const { ordinary } = await seed(t);

    const out = await input(t, ordinary);

    expect(out.kind).toBe("ok");
    if (out.kind !== "ok") return;
    expect(out.requests[0]).toEqual(
      expect.objectContaining({ variant: ["insert"], variantName: ["chrome"] }),
    );
  });

  test("a parallel leaf is scoped by its own ids, with the insert above it taken out", async () => {
    const t = convexTest(schema, modules);
    const { moved } = await seed(t);
    const refractor = await insertRow(t, {
      level: "parallel",
      value: "Kanji Refractor",
      parentId: moved,
      platformData: { bsc: { b0: "kanji-refractor", b1: "parallel" } },
      platformFacets: { bsc: { b0: "variantName", b1: "variant" } },
    });

    const out = await input(t, refractor);

    expect(out.kind).toBe("ok");
    if (out.kind !== "ok") return;
    expect(out.requests).toEqual([
      expect.objectContaining({ variant: ["parallel"], variantName: ["kanji-refractor"] }),
    ]);
    // The set is still read from the chain.
    expect(out.setId).not.toBeNull();
  });

  test("a parallel leaf never inherits the insert's variant: without its own variant id the Insert type's applies", async () => {
    const t = convexTest(schema, modules);
    const { moved } = await seed(t);
    const plain = await insertRow(t, {
      level: "parallel",
      value: "Gold",
      parentId: moved,
      platformData: { bsc: { b0: "kanji-gold" } },
      platformFacets: { bsc: { b0: "variantName" } },
    });

    const out = await input(t, plain);

    expect(out.kind).toBe("ok");
    if (out.kind !== "ok") return;
    expect(out.requests[0]).toEqual(
      expect.objectContaining({ variant: ["insert"], variantName: ["kanji-gold"] }),
    );
  });
  test("a NEO-189 setName-split parallel under an ordinary insert keeps the full chain exactly as on main", async () => {
    const t = convexTest(schema, modules);
    const { ordinary } = await seed(t);
    // Its own slot is a setName split; the insert above it names variantName.
    const split = await insertRow(t, {
      level: "parallel",
      value: "Chrome Gold",
      parentId: ordinary,
      platformData: { bsc: { b0: "bowman-chrome-gold" } },
      platformFacets: { bsc: { b0: "setName" } },
    });

    const out = await input(t, split);

    expect(out.kind).toBe("ok");
    if (out.kind !== "ok") return;
    // The insert is NOT taken out: its variantName still scopes the request.
    expect(out.requests).toEqual([
      expect.objectContaining({
        setName: ["bowman-chrome-gold"],
        variantName: ["chrome"],
        variant: ["insert"],
      }),
    ]);
  });
});
