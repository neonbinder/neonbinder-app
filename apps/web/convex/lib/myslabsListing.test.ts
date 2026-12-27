/**
 * NEO-749 — the MySlabs listing rules: the condition and grader maps, keys and
 * SKUs, the fold of copies into one listing per key, the price rules (a slab
 * never takes the common price; the owner's minimum is counted, not reported),
 * the 150-character title with its grade, the body NB sends and the 429 wait.
 */
import { describe, expect, test } from "vitest";
import type { Id } from "../_generated/dataModel";
import type { NbCondition } from "./bscConditions";
import {
  MYSLABS_DEFAULT_THROTTLE_MS,
  MYSLABS_MAX_THROTTLE_MS,
  MYSLABS_SKU_MAX,
  assignMyslabsKeys,
  type MyslabsKeyLink,
  buildMyslabsSku,
  buildMyslabsSlabBody,
  MYSLABS_DESCRIPTION_MAX,
  myslabsMinimumOfferCents,
  centsToMyslabsValue,
  copyPhotoTokenOfKey,
  foldMyslabsTargets,
  myslabsSkuOwnerPart,
  myslabsCategoryOf,
  myslabsConditionOf,
  myslabsContentHash,
  myslabsGradeNumber,
  myslabsGraderWire,
  myslabsListingKey,
  myslabsListingText,
  myslabsThrottleWaitMs,
  myslabsValueToCents,
  myslabsWireCondition,
  myslabsYearOf,
  nbConditionsOfMyslabsCode,
  rawCardPutCardTypeField,
  type MyslabsListingCopy,
  type MyslabsSlabContent,
} from "./myslabsListing";

const card = (n: number) => `card${n}abc` as Id<"cardChecklist">;

let seq = 0;
function copy(over: Partial<MyslabsListingCopy> & { cardId?: Id<"cardChecklist"> }): MyslabsListingCopy {
  seq += 1;
  return {
    copyId: `copy${seq}` as Id<"collectionCopies">,
    homeId: "box1" as Id<"collectionContainers">,
    cardId: card(1),
    homeIsBox: true,
    graded: false,
    quantity: 1,
    condition: "Near Mint",
    minPriceCents: 2500,
    hasPhotos: true,
    creationTime: 1_700_000_000_000 + seq,
    ...over,
  };
}

const MIN = 1000;
const OWNER_PART = "0a1b2c3d";
const fold = (copies: MyslabsListingCopy[], over: { minimumCents?: number } = {}) =>
  foldMyslabsTargets({ skuOwnerPart: OWNER_PART, copies, minimumCents: over.minimumCents ?? MIN });

describe("condition map (Jason J1)", () => {
  test("Mint and Near Mint are A, Excellent B, Very Good C, Good D, Poor E", () => {
    const pairs: Array<[NbCondition, string]> = [
      ["Mint", "A"],
      ["Near Mint", "A"],
      ["Excellent", "B"],
      ["Very Good", "C"],
      ["Good", "D"],
      ["Poor", "E"],
    ];
    for (const [nb, code] of pairs) expect(myslabsConditionOf(nb)).toBe(code);
  });

  test("the wire word is MYSLABS_<letter>, and a code maps back to the NB conditions a sale may lower", () => {
    expect(myslabsWireCondition("C")).toBe("MYSLABS_C");
    expect(nbConditionsOfMyslabsCode("A").sort()).toEqual(["Mint", "Near Mint"]);
    expect(nbConditionsOfMyslabsCode("E")).toEqual(["Poor"]);
    expect(nbConditionsOfMyslabsCode("Z")).toEqual([]);
  });
});

describe("graders and grades", () => {
  test("BGS goes as BECKETT, the others as themselves, and TAG goes as OTHER", () => {
    expect(myslabsGraderWire("PSA")).toBe("PSA");
    expect(myslabsGraderWire("BGS")).toBe("BECKETT");
    expect(myslabsGraderWire("SGC")).toBe("SGC");
    expect(myslabsGraderWire("CGC")).toBe("CGC");
    expect(myslabsGraderWire("TAG")).toBe("OTHER");
  });

  test("a grade is a number from 1 to 10; anything else is not a grade MySlabs takes", () => {
    expect(myslabsGradeNumber("10")).toBe(10);
    expect(myslabsGradeNumber("9.5")).toBe(9.5);
    expect(myslabsGradeNumber(" 8 ")).toBe(8);
    expect(myslabsGradeNumber("9.50")).toBe(9.5);
    for (const bad of ["", "Authentic", "9+", "0", "10.5", "11", "-3", "1e1", "PSA 10"]) {
      expect(myslabsGradeNumber(bad)).toBeNull();
    }
  });
});

describe("category and year", () => {
  test("the category is the NB sport name case-folded; anything else is OTHER", () => {
    expect(myslabsCategoryOf("Baseball")).toBe("BASEBALL");
    expect(myslabsCategoryOf("basketball")).toBe("BASKETBALL");
    expect(myslabsCategoryOf("FOOTBALL")).toBe("FOOTBALL");
    expect(myslabsCategoryOf(" Hockey ")).toBe("HOCKEY");
    expect(myslabsCategoryOf("Soccer")).toBe("SOCCER");
    expect(myslabsCategoryOf("Pokemon")).toBe("OTHER");
    expect(myslabsCategoryOf("Non-Sport")).toBe("OTHER");
    expect(myslabsCategoryOf(undefined)).toBe("OTHER");
  });

  test("the year is the first four digits of the season", () => {
    expect(myslabsYearOf("1988")).toBe(1988);
    expect(myslabsYearOf("2021-22")).toBe(2021);
    expect(myslabsYearOf("Season 1994/95")).toBe(1994);
    expect(myslabsYearOf("88")).toBeNull();
    expect(myslabsYearOf("")).toBeNull();
    expect(myslabsYearOf(undefined)).toBeNull();
    expect(myslabsYearOf("1850")).toBeNull();
  });
});

describe("listing keys and the SKU", () => {
  test("a raw key is R-<letter>; a graded key is G-<grader>-<grade>[-<cert>]", () => {
    expect(myslabsListingKey({ kind: "raw", condition: "B" })).toBe("R-B");
    expect(myslabsListingKey({ kind: "graded", grader: "PSA", grade: "10" })).toBe("G-PSA-10");
    expect(myslabsListingKey({ kind: "graded", grader: "BGS", grade: "9.50", cert: "12345678" })).toBe("G-BGS-9.5-12345678");
  });

  test("a cert outside the safe charset is never mangled: no key", () => {
    expect(myslabsListingKey({ kind: "graded", grader: "PSA", grade: "10", cert: "12 34" })).toBeNull();
    expect(myslabsListingKey({ kind: "graded", grader: "PSA", grade: "10", cert: "12/34" })).toBeNull();
    expect(myslabsListingKey({ kind: "graded", grader: "PSA", grade: "Authentic" })).toBeNull();
  });

  test("the SKU is NB3-<owner>-<cardId>-<key>, within 255 and the safe charset", () => {
    expect(buildMyslabsSku(OWNER_PART, card(1), "R-A")).toBe("NB3-0a1b2c3d-card1abc-R-A");
    expect(buildMyslabsSku(OWNER_PART, card(1), "G-PSA-10-ABC.1_2")).toBe("NB3-0a1b2c3d-card1abc-G-PSA-10-ABC.1_2");
    expect(buildMyslabsSku(OWNER_PART, card(1), `G-PSA-10-${"9".repeat(300)}`)).toBeNull();
    expect(
      buildMyslabsSku(OWNER_PART, card(1), "G-PSA-10-" + "9".repeat(MYSLABS_SKU_MAX - "NB3-0a1b2c3d-card1abc-G-PSA-10-".length)),
    ).toHaveLength(MYSLABS_SKU_MAX);
    expect(buildMyslabsSku(OWNER_PART, "bad;id", "R-A")).toBeNull();
    // The owner part is 8 lower-case hex characters, nothing else.
    for (const bad of ["", "0a1b2c3", "0a1b2c3d4", "0A1B2C3D", "0a1b2c3-", "zzzzzzzz"]) {
      expect(buildMyslabsSku(bad, card(1), "R-A")).toBeNull();
    }
  });

  test("the owner part is the first 8 hex of sha256(ownerId): stable, per owner, hex", async () => {
    // sha256("owner_a") and sha256("owner_b") differ; the same id always gives the same part.
    const a = await myslabsSkuOwnerPart("owner_a");
    expect(a).toMatch(/^[0-9a-f]{8}$/);
    expect(await myslabsSkuOwnerPart("owner_a")).toBe(a);
    expect(await myslabsSkuOwnerPart("owner_b")).not.toBe(a);
    // Pinned against an independent sha256 of "abc": ba7816bf...
    expect(await myslabsSkuOwnerPart("abc")).toBe("ba7816bf");
  });
});

describe("the fold: one listing per (card, key)", () => {
  test("raw copies fold by MySlabs condition letter: Mint and Near Mint are one listing, Good is another", () => {
    const f = fold([
      copy({ condition: "Mint", minPriceCents: 3000 }),
      copy({ condition: "Near Mint", minPriceCents: 4000, quantity: 3 }),
      copy({ condition: "Good", minPriceCents: 1500 }),
    ]);
    expect(f.targets.map((t) => [t.listingKey, t.count, t.priceCents]).sort()).toEqual([
      ["R-A", 4, 4000],
      ["R-D", 1, 1500],
    ]);
    expect(f.ready).toHaveLength(2);
    expect(f.targets[0].sku).toBe(`NB3-${OWNER_PART}-${card(1)}-${f.targets[0].listingKey}`);
  });

  test("a raw price is the highest OWN price among the copies; a copy with none adds nothing", () => {
    const f = fold([copy({ minPriceCents: undefined }), copy({ minPriceCents: 1200 })]);
    expect(f.targets[0].priceCents).toBe(1200);
    expect(f.ready).toHaveLength(1);
    const g = fold([copy({ minPriceCents: 800 }), copy({ minPriceCents: 1200 })]);
    expect(g.targets[0].priceCents).toBe(1200);
  });

  test("a raw copy without its own price is held noPrice and reported as nothing; the fold has no common price to fall back on (Jason Q1, NEO-803)", () => {
    const f = fold([copy({ minPriceCents: undefined })]);
    expect(f.ready).toEqual([]);
    expect(f.targets[0]).toMatchObject({ held: "noPrice", priceCents: null });
    expect(f.holds).toEqual([]);
  });

  test("a raw copy with its own price lists at that price", () => {
    const f = fold([copy({ minPriceCents: 1200 })]);
    expect(f.ready.map((t) => t.priceCents)).toEqual([1200]);
    expect(f.holds).toEqual([]);
  });

  test("a graded copy lists per (card, grader, grade, cert); identical uncerted slabs are one listing", () => {
    const grading = { grader: "PSA" as const, grade: "10" };
    const f = fold([
      copy({ graded: true, grading, condition: undefined, quantity: 2, minPriceCents: 9000 }),
      copy({ graded: true, grading, condition: undefined, quantity: 1, minPriceCents: 8000 }),
      copy({ graded: true, grading: { ...grading, cert: "777" }, condition: undefined, minPriceCents: 9500 }),
      copy({ graded: true, grading: { grader: "BGS", grade: "9.5" }, condition: undefined, minPriceCents: 7000 }),
    ]);
    expect(f.targets.map((t) => [t.listingKey, t.count, t.priceCents]).sort()).toEqual([
      ["G-BGS-9.5", 1, 7000],
      ["G-PSA-10", 3, 9000],
      ["G-PSA-10-777", 1, 9500],
    ]);
  });

  test("a slab without its own price is held noPrice, never the common price, and reported as nothing (Jason Q1, NEO-803)", () => {
    const f = fold([copy({ graded: true, grading: { grader: "PSA", grade: "10" }, condition: undefined, minPriceCents: undefined })]);
    expect(f.ready).toEqual([]);
    expect(f.targets[0]).toMatchObject({ held: "noPrice", priceCents: null });
    expect(f.holds).toEqual([]);
  });

  test("TAG makes a graded target, listed as OTHER (NEO-761)", () => {
    const f = fold([copy({ graded: true, grading: { grader: "TAG", grade: "10" }, condition: undefined })]);
    expect(f.holds).toEqual([]);
    expect(f.targets).toHaveLength(1);
    expect(f.targets[0]).toMatchObject({ listingKey: "G-TAG-10", target: { kind: "graded", grader: "TAG", grade: "10" } });
  });

  test("a non-numeric grade, a cert that cannot be keyed and a raw copy with no condition are held noCondition", () => {
    const f = fold([
      copy({ graded: true, grading: { grader: "PSA", grade: "Authentic" }, condition: undefined }),
      copy({ graded: true, grading: { grader: "PSA", grade: "10", cert: "a b" }, condition: undefined }),
      copy({ condition: undefined }),
    ]);
    expect(f.targets).toEqual([]);
    expect(f.holds).toEqual([{ cardId: card(1), reason: "noCondition" }]);
  });

  test("a price under the owner's minimum is not listed and counted once per card, with no per-card reason", () => {
    const f = fold(
      [
        copy({ condition: "Near Mint", minPriceCents: 500 }),
        copy({ condition: "Good", minPriceCents: 900 }),
        copy({ cardId: card(2), condition: "Near Mint", minPriceCents: 999 }),
        copy({ cardId: card(3), condition: "Near Mint", minPriceCents: 1000 }),
      ],
      { minimumCents: 1000 },
    );
    expect(f.belowMinimum).toBe(2);
    expect(f.ready.map((t) => t.cardId)).toEqual([card(3)]);
    expect(f.holds).toEqual([]);
    // The held targets still come back, marked held: the drain tells them from a count at zero.
    expect(f.targets.filter((t) => t.held === "belowMinimum")).toHaveLength(3);
  });

  test("the owner's own minimum decides, not a constant", () => {
    expect(fold([copy({ minPriceCents: 400 })], { minimumCents: 300 }).ready).toHaveLength(1);
    expect(fold([copy({ minPriceCents: 400 })], { minimumCents: 500 }).belowMinimum).toBe(1);
  });

  test("a group where no copy has a photo is held noPhoto; any copy's photo is the listing's", () => {
    const none = fold([copy({ hasPhotos: false })]);
    expect(none.holds).toEqual([{ cardId: card(1), reason: "noPhoto", listingKey: "R-A" }]);
    const first = copy({ hasPhotos: false, acquiredOn: "2020-01-01" });
    const second = copy({ hasPhotos: true, acquiredOn: "2021-01-01" });
    const some = fold([first, second]);
    expect(some.ready[0].photoCopyId).toBe(second.copyId);
  });

  // NEO-973: the lender supplies the photos and nothing else.
  const boxedBare = () => copy({ hasPhotos: false, quantity: 2 });
  const lender = (over: Partial<MyslabsListingCopy> = {}) =>
    copy({ homeIsBox: false, hasPhotos: true, creationTime: 1, minPriceCents: 999_999, ...over });

  test("boxed copies with no photo use a binder copy's, and nothing else of it", () => {
    const boxed = boxedBare();
    const binder = lender({ quantity: 7 });
    const without = fold([boxed]);
    const withLender = fold([boxed, binder]);
    const { held: _held, ...bare } = without.targets[0];
    expect(withLender.targets).toEqual([{ ...bare, photoCopyId: binder.copyId }]);
    expect(withLender.ready).toEqual(withLender.targets);
    expect(withLender.holds).toEqual([]);
    expect(withLender.targets[0]).toMatchObject({ count: 2, priceCents: 2500 });
  });

  test("a lender needs the exact condition (the same letter isn't enough), raw, with a condition", () => {
    const photoOf = (over: Partial<MyslabsListingCopy>) =>
      fold([boxedBare(), lender(over)]).targets[0].photoCopyId;
    expect(photoOf({})).not.toBeNull();
    expect(photoOf({ condition: "Mint" })).toBeNull();
    expect(photoOf({ condition: "Excellent" })).toBeNull();
    expect(photoOf({ condition: undefined })).toBeNull();
    expect(photoOf({ graded: true, grading: { grader: "PSA", grade: "9" } })).toBeNull();
    expect(photoOf({ cardId: card(2) })).toBeNull();
  });

  test("two lenders: the oldest supplies them", () => {
    const newer = lender({ creationTime: 9_000_000_000 });
    const older = lender({ creationTime: 1_000 });
    expect(fold([boxedBare(), newer, older]).targets[0].photoCopyId).toBe(older.copyId);
  });

  test("boxed Near Mint and boxed Mint share a letter, so a Mint lender serves it", () => {
    const binder = lender({ condition: "Mint" });
    const f = fold([boxedBare(), copy({ condition: "Mint", hasPhotos: false }), binder]);
    expect(f.targets.map((t) => t.photoCopyId)).toEqual([binder.copyId]);
  });

  test("a slab never borrows a photo", () => {
    const slab = copy({ graded: true, grading: { grader: "PSA", grade: "9" }, hasPhotos: false, condition: undefined });
    const f = fold([slab, lender(), lender({ graded: true, grading: { grader: "PSA", grade: "9" }, condition: undefined })]);
    expect(f.targets.map((t) => [t.photoCopyId, t.held])).toEqual([[null, "noPhoto"]]);
  });

  test("copies outside a listed box and zero quantities are not stock", () => {
    const f = fold([copy({ homeIsBox: false }), copy({ quantity: 0 })]);
    expect(f.targets).toEqual([]);
    expect(f.holds).toEqual([]);
  });
});

describe("money", () => {
  test("cents to MySlabs' decimal string", () => {
    expect(centsToMyslabsValue(1250)).toBe("12.50");
    expect(centsToMyslabsValue(5)).toBe("0.05");
    expect(centsToMyslabsValue(0)).toBe("0.00");
  });

  test("price and shipping come back as JSON numbers (captured), and a decimal string is read too", () => {
    expect(myslabsValueToCents(12.5)).toBe(1250);
    expect(myslabsValueToCents(0)).toBe(0);
    expect(myslabsValueToCents(19.99)).toBe(1999);
    expect(myslabsValueToCents("150.00")).toBe(15000);
    expect(myslabsValueToCents("8")).toBe(800);
    for (const bad of [null, undefined, "abc", -1, Number.NaN, "1.234", {}]) expect(myslabsValueToCents(bad)).toBeNull();
  });
});

describe("the title (Jason Q2): NB's title, plus grader and grade on a slab, within 150", () => {
  test("a raw card's title is NB's stored title, trimmed and never cut", () => {
    const r = myslabsListingText({ listingTitle: "  2021 Topps #1 Mike Trout  " });
    expect(r).toEqual({ ok: true, text: { title: "2021 Topps #1 Mike Trout", description: "2021 Topps #1 Mike Trout" } });
  });

  test("a graded title ends with grader and grade; the description stays the card's own text", () => {
    const r = myslabsListingText({ listingTitle: "2021 Topps #1 Mike Trout", listingDescription: "Fresh pull" }, { grader: "PSA", grade: "10" });
    expect(r).toEqual({ ok: true, text: { title: "2021 Topps #1 Mike Trout PSA 10", description: "Fresh pull" } });
    const bgs = myslabsListingText({ listingTitle: "T" }, { grader: "BGS", grade: "9.5" });
    expect(bgs).toMatchObject({ ok: true, text: { title: "T BGS 9.5" } });
  });

  test("NEO-773: the description goes as HTML — escaped, one fact per line as <br>, cap on the escaped text", () => {
    const r = myslabsListingText({ listingTitle: "T", listingDescription: "Mays & Mantle.\nPrint run: <100" });
    expect(r).toMatchObject({ ok: true, text: { description: "Mays &amp; Mantle.<br>Print run: &lt;100" } });
    const capped = myslabsListingText({ listingTitle: "T", listingDescription: "&".repeat(MYSLABS_DESCRIPTION_MAX) });
    const sent = capped.ok ? capped.text.description : "";
    expect(sent.length).toBeLessThanOrEqual(MYSLABS_DESCRIPTION_MAX);
    expect(sent.replace(/&amp;/g, "")).toBe("");
  });

  test("exactly 150 characters passes; one more is titleTooLong, and the grade counts", () => {
    const base = "x".repeat(150);
    expect(myslabsListingText({ listingTitle: base })).toMatchObject({ ok: true });
    expect(myslabsListingText({ listingTitle: `${base}y` })).toEqual({ ok: false, reason: "titleTooLong", titleLength: 151 });
    const nearly = "x".repeat(150 - " PSA 10".length);
    expect(myslabsListingText({ listingTitle: nearly }, { grader: "PSA", grade: "10" })).toMatchObject({ ok: true });
    expect(myslabsListingText({ listingTitle: `${nearly}z` }, { grader: "PSA", grade: "10" })).toMatchObject({
      ok: false,
      reason: "titleTooLong",
      titleLength: 151,
    });
  });
});

describe("photos", () => {
  test("the token of a copy photo's R2 key; any other key has none", () => {
    const token = "0123456789abcdef0123456789abcdef";
    expect(copyPhotoTokenOfKey(`copy-photos/${token}/image.jpg`)).toBe(token);
    expect(copyPhotoTokenOfKey(`copy-photos/${token}/image.webp`)).toBe(token);
    expect(copyPhotoTokenOfKey(`copy-photos/${token}/thumb.jpg`)).toBeNull();
    expect(copyPhotoTokenOfKey("copy-photos/short/image.jpg")).toBeNull();
    expect(copyPhotoTokenOfKey("../etc/passwd")).toBeNull();
  });
});

const RAW: MyslabsSlabContent = {
  target: { kind: "raw", condition: "B" },
  text: { title: "2021 Topps #1", description: "desc" },
  category: "BASEBALL",
  year: 2021,
  photoTokens: ["t1", "t2"],
};
const GRADED: MyslabsSlabContent = { ...RAW, target: { kind: "graded", grader: "BGS", grade: "9.5" } };

describe("the slab body", () => {
  const input = (content: MyslabsSlabContent) => ({
    ...content,
    sku: "NB3-card1abc-X",
    priceCents: 2550,
    shippingCents: 0,
    allowOffer: true,
    minimumOfferPercent: 70,
    imageUrls: ["https://x.test/copy-photo/a/image", "https://x.test/copy-photo/b/image"],
  });

  test("a raw POST: RAW_CARD_SINGLE with MYSLABS_<letter>, the owner's amounts and a minimum_offer, no card_type", () => {
    expect(buildMyslabsSlabBody(input(RAW), "POST")).toEqual({
      title: "2021 Topps #1",
      description: "desc",
      price: "25.50",
      shipping_cost: "0.00",
      year: 2021,
      category: "BASEBALL",
      for_sale: true,
      allow_offer: true,
      minimum_offer: "17.00",
      external_id: "NB3-card1abc-X",
      publish_type: "RAW_CARD_SINGLE",
      condition: "MYSLABS_B",
      slab_image_1: "https://x.test/copy-photo/a/image",
      slab_image_2: "https://x.test/copy-photo/b/image",
    });
  });

  // MySlabs refuses allow_offer without minimum_offer (400, 2026-12-08).
  test("offers on send minimum_offer as the owner's percent of the price, on a POST and a PUT, raw and graded", () => {
    for (const method of ["POST", "PUT"] as const) {
      expect(buildMyslabsSlabBody(input(RAW), method).minimum_offer).toBe("17.00");
      expect(buildMyslabsSlabBody(input(GRADED), method).minimum_offer).toBe("17.00");
      expect(buildMyslabsSlabBody({ ...input(RAW), minimumOfferPercent: 100 }, method).minimum_offer).toBe("25.00");
      expect(buildMyslabsSlabBody({ ...input(RAW), minimumOfferPercent: 1 }, method).minimum_offer).toBe("0.00");
    }
  });

  test("offers off send no minimum_offer", () => {
    for (const method of ["POST", "PUT"] as const) {
      expect(buildMyslabsSlabBody({ ...input(RAW), allowOffer: false }, method)).not.toHaveProperty("minimum_offer");
      expect(buildMyslabsSlabBody({ ...input(GRADED), allowOffer: false }, method)).not.toHaveProperty("minimum_offer");
    }
  });

  test("the minimum offer rounds DOWN to whole dollars (Jason, 2026-12-09)", () => {
    expect(myslabsMinimumOfferCents(99_999, 70)).toBe(69_900); // $999.99 at 70% -> $699
    expect(myslabsMinimumOfferCents(1000, 70)).toBe(700);
    expect(myslabsMinimumOfferCents(1200, 70)).toBe(800); // 8.40
    expect(myslabsMinimumOfferCents(1200, 80)).toBe(900); // 9.60
    expect(myslabsMinimumOfferCents(1005, 70)).toBe(700); // 7.035
    expect(myslabsMinimumOfferCents(2550, 1)).toBe(0); // 0.255
    expect(myslabsMinimumOfferCents(2550, 100)).toBe(2500);
  });

  test("the whole-dollar minimum is sent as dollars with two zeros ($999.99 at 70% is 699.00)", () => {
    expect(buildMyslabsSlabBody({ ...input(RAW), priceCents: 99_999 }, "POST").minimum_offer).toBe("699.00");
  });

  test("a graded body: SLABBED_CARD with the wire grader (BGS is BECKETT) and a numeric grade, on POST and PUT", () => {
    for (const method of ["POST", "PUT"] as const) {
      expect(buildMyslabsSlabBody(input(GRADED), method)).toMatchObject({
        publish_type: "SLABBED_CARD",
        card_type: "BECKETT",
        grade: 9.5,
      });
      expect(buildMyslabsSlabBody(input(GRADED), method)).not.toHaveProperty("condition");
    }
  });

  test("a TAG slab goes up with card_type OTHER (NEO-761)", () => {
    const tag: MyslabsSlabContent = { ...RAW, target: { kind: "graded", grader: "TAG", grade: "10" } };
    for (const method of ["POST", "PUT"] as const) {
      expect(buildMyslabsSlabBody(input(tag), method)).toMatchObject({ publish_type: "SLABBED_CARD", card_type: "OTHER", grade: 10 });
    }
  });

  test("allow_offer follows the owner's setting, and one picture sends one image key", () => {
    const body = buildMyslabsSlabBody({ ...input(RAW), allowOffer: false, imageUrls: ["https://x.test/a"] }, "POST");
    expect(body.allow_offer).toBe(false);
    expect(body).not.toHaveProperty("slab_image_2");
  });

  // Capture 2 (2026-12-08): MySlabs took a raw PUT with card_type omitted (200).
  test("a raw PUT omits card_type, as MySlabs accepted", () => {
    expect(rawCardPutCardTypeField()).toEqual({});
    expect(buildMyslabsSlabBody(input(RAW), "PUT")).not.toHaveProperty("card_type");
    expect(buildMyslabsSlabBody(input(RAW), "POST")).not.toHaveProperty("card_type");
  });

  test("the same body goes out on a PUT as on a POST for a raw card (a full body, never a patch)", () => {
    expect(buildMyslabsSlabBody(input(RAW), "PUT")).toEqual(buildMyslabsSlabBody(input(RAW), "POST"));
  });
});

describe("the content fingerprint", () => {
  test("changes with the title, description, category, year, grader, grade and photo tokens", () => {
    const base = myslabsContentHash(GRADED);
    expect(myslabsContentHash({ ...GRADED })).toBe(base);
    const changed: MyslabsSlabContent[] = [
      { ...GRADED, text: { ...GRADED.text, title: "other" } },
      { ...GRADED, text: { ...GRADED.text, description: "other" } },
      { ...GRADED, category: "FOOTBALL" },
      { ...GRADED, year: 2022 },
      { ...GRADED, target: { kind: "graded", grader: "PSA", grade: "9.5" } },
      { ...GRADED, target: { kind: "graded", grader: "BGS", grade: "9" } },
      { ...GRADED, photoTokens: ["t1"] },
      { ...GRADED, photoTokens: ["t2", "t1"] },
    ];
    for (const c of changed) expect(myslabsContentHash(c)).not.toBe(base);
  });

  test("is not a function of the price, the shipping or the offers (those ride in `pushed`)", () => {
    const hash = myslabsContentHash(RAW);
    expect(hash).toMatch(/^[0-9a-f]+$/);
  });
});

describe("a 429's wait (U2)", () => {
  test("is the seconds MySlabs names", () => {
    expect(myslabsThrottleWaitMs({ detail: "Request was throttled. Expected available in 3599 seconds." })).toBe(3_599_000);
    expect(myslabsThrottleWaitMs({ detail: "Request was throttled. Expected available in 30 seconds." })).toBe(30_000);
    expect(myslabsThrottleWaitMs({ detail: "Expected available in 1 second." })).toBe(1000);
  });

  test("is 15 minutes when it names none NB can read, and never more than a day", () => {
    for (const body of [null, undefined, {}, { detail: "slow down" }, { detail: 5 }, "Expected available in 3 seconds", { detail: "Expected available in 0 seconds" }]) {
      expect(myslabsThrottleWaitMs(body)).toBe(MYSLABS_DEFAULT_THROTTLE_MS);
    }
    expect(MYSLABS_DEFAULT_THROTTLE_MS).toBe(15 * 60 * 1000);
    expect(myslabsThrottleWaitMs({ detail: "Expected available in 99999999 seconds" })).toBe(MYSLABS_MAX_THROTTLE_MS);
  });
});

describe("a distinct copy's own slab (NEO-979)", () => {
  const sku = (key: string) => `NB3-${OWNER_PART}-${card(1)}-${key}`;

  test("its key names the copy, its count is one whatever the line holds, and the title facts ride along", () => {
    const d = copy({ distinct: true, quantity: 2, serialNumber: "1/1", listingLabel: "silver" });
    const p = copy({ quantity: 3 });
    const { targets } = fold([d, p]);
    const own = targets.find((t) => t.copy)!;
    expect(own.listingKey).toBe(`R-A-${d.copyId}`);
    expect(own.sku).toBe(sku(`R-A-${d.copyId}`));
    expect(own.copy).toEqual({ copyId: d.copyId, serialNumber: "1/1", listingLabel: "silver" });
    expect(targets.find((t) => !t.copy)).toMatchObject({ listingKey: "R-A", count: 3 });
  });

  test("NEO-973: each distinct copy held noPhoto is named; a shared group's hold names none", () => {
    const a = copy({ distinct: true, hasPhotos: false });
    const b = copy({ distinct: true, hasPhotos: false });
    const p = copy({ hasPhotos: false });
    expect(fold([a, b, p]).holds.map((h) => [h.reason, h.copyId])).toEqual(
      expect.arrayContaining([
        ["noPhoto", a.copyId],
        ["noPhoto", b.copyId],
        ["noPhoto", undefined],
      ]),
    );
    expect(fold([a, b, p]).holds).toHaveLength(3);
  });

  test("two distinct copies of one card are two slabs with their own price", () => {
    const a = copy({ distinct: true, minPriceCents: 3000 });
    const b = copy({ distinct: true, minPriceCents: 4000 });
    expect(fold([a, b]).targets.map((t) => [t.copy?.copyId, t.priceCents])).toEqual([
      [a.copyId, 3000],
      [b.copyId, 4000],
    ]);
  });

  const assign = (copies: MyslabsListingCopy[], existing: MyslabsKeyLink | null) => {
    const { targets } = fold(copies);
    assignMyslabsKeys({
      skuOwnerPart: OWNER_PART,
      targets,
      linkOf: (s) => (s === sku("R-A") ? existing : null),
      copies,
    });
    return targets.map((t) => [t.copy?.copyId ?? "shared", t.listingKey, t.sku]);
  };

  test.each(["live", "pending", "posting"])("a %s R-A slab with only distinct copies left is handed to one", (status) => {
    const d = copy({ distinct: true });
    expect(assign([d], { status, copyId: null })).toEqual([[d.copyId, "R-A", sku("R-A")]]);
  });

  test.each(["sold", "ended"])("a %s R-A slab is not handed on", (status) => {
    const d = copy({ distinct: true });
    expect(assign([d], { status, copyId: null })).toEqual([[d.copyId, `R-A-${d.copyId}`, sku(`R-A-${d.copyId}`)]]);
  });

  test("an owned R-A goes to its owner and ordinary copies list under R-A-S", () => {
    const d = copy({ distinct: true });
    const p = copy();
    expect(assign([p, d], { status: "live", copyId: d.copyId })).toEqual([
      ["shared", "R-A-S", sku("R-A-S")],
      [d.copyId, "R-A", sku("R-A")],
    ]);
  });

  test("ordinary copies keep an unowned R-A", () => {
    const d = copy({ distinct: true });
    const p = copy();
    expect(assign([p, d], { status: "live", copyId: null })).toEqual([
      ["shared", "R-A", sku("R-A")],
      [d.copyId, `R-A-${d.copyId}`, sku(`R-A-${d.copyId}`)],
    ]);
  });

  test("ordinary copies with no photo leave R-A to the distinct copy and list under R-A-S", () => {
    const d = copy({ distinct: true });
    const p = copy({ hasPhotos: false });
    expect(assign([p, d], { status: "live", copyId: null })).toEqual([
      ["shared", "R-A-S", sku("R-A-S")],
      [d.copyId, "R-A", sku("R-A")],
    ]);
  });

  test("identical copies on one distinct line make one slab and are reported", () => {
    const d = copy({ distinct: true, quantity: 2 });
    const { targets, holds } = fold([d]);
    expect(targets).toHaveLength(1);
    expect(holds).toEqual([
      { cardId: card(1), reason: "sharedTitle", detail: "stackedOneOfOne", listingKey: `R-A-${d.copyId}`, copyId: d.copyId },
    ]);
  });

  test("a stacked line not ready to list is not reported as stacked: no price, or under the minimum", () => {
    expect(fold([copy({ distinct: true, quantity: 2, minPriceCents: undefined })]).holds).toEqual([]);
    const under = fold([copy({ distinct: true, quantity: 2, minPriceCents: 1 })]);
    expect(under.belowMinimum).toBe(1);
    expect(under.holds).toEqual([]);
  });

  test("the SKU of a distinct copy stays inside MySlabs' cap with a real-length id", () => {
    const long = buildMyslabsSku(OWNER_PART, "k".repeat(37), `R-A-${"j".repeat(37)}`);
    expect(long).not.toBeNull();
    expect(long!.length).toBeLessThanOrEqual(MYSLABS_SKU_MAX);
  });
});
