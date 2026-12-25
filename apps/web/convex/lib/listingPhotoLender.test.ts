import { describe, expect, test } from "vitest";
import { canLendPhoto, lenderReachesListing, pickPhotoCopy, type LenderCopy } from "./listingPhotoLender";

const binder = (over: Partial<LenderCopy> = {}): LenderCopy => ({
  homeIsBox: false,
  graded: false,
  quantity: 1,
  condition: "Near Mint",
  hasPhotos: true,
  ...over,
});
const boxed = (over: Partial<LenderCopy> = {}): LenderCopy => binder({ homeIsBox: true, hasPhotos: false, ...over });

describe("canLendPhoto (NEO-973)", () => {
  test("a raw copy outside the listed boxes, with photos and a condition", () => {
    expect(canLendPhoto(binder())).toBe(true);
  });

  test("never a listed-box copy, a slab, a copy with no photo or no condition, or no whole copy", () => {
    expect(canLendPhoto(binder({ homeIsBox: true }))).toBe(false);
    expect(canLendPhoto(binder({ graded: true }))).toBe(false);
    expect(canLendPhoto(binder({ hasPhotos: false }))).toBe(false);
    expect(canLendPhoto(binder({ condition: undefined }))).toBe(false);
    expect(canLendPhoto(binder({ quantity: 0 }))).toBe(false);
    expect(canLendPhoto(binder({ quantity: 1.5 }))).toBe(false);
  });
});

describe("pickPhotoCopy (NEO-973)", () => {
  const aged = (copyId: string, creationTime: number, hasPhotos = true) => ({
    copyId,
    homeId: "h",
    creationTime,
    hasPhotos,
  });

  test("the oldest boxed copy with photos beats an older lender", () => {
    expect(pickPhotoCopy([aged("a", 5_000_000_000, false), aged("b", 9_000_000_000)], [aged("lender", 1)])).toBe("b");
  });

  test("with no boxed photo, the oldest lender; with neither, none", () => {
    const boxedCopies = [aged("a", 1, false)];
    expect(pickPhotoCopy(boxedCopies, [aged("new", 9_000_000_000), aged("old", 1_000)])).toBe("old");
    expect(pickPhotoCopy(boxedCopies, [])).toBeNull();
    expect(pickPhotoCopy(boxedCopies)).toBeNull();
  });
});

describe("lenderReachesListing (NEO-973)", () => {
  test("a boxed copy in the group with no photo", () => {
    expect(lenderReachesListing({ condition: "Near Mint" }, [boxed()])).toBe(true);
  });

  test("not when a boxed copy of the group has its own photo", () => {
    expect(lenderReachesListing({ condition: "Near Mint" }, [boxed(), boxed({ hasPhotos: true })])).toBe(false);
  });

  test("not when nothing raw with a condition is boxed", () => {
    expect(lenderReachesListing({ condition: "Near Mint" }, [])).toBe(false);
    expect(
      lenderReachesListing({ condition: "Near Mint" }, [
        boxed({ graded: true }),
        boxed({ condition: undefined }),
        boxed({ quantity: 0 }),
        binder({ hasPhotos: false }),
      ]),
    ).toBe(false);
  });

  test("another condition: only where some marketplace groups them", () => {
    // eBay's NM bucket and MySlabs' letter A hold Mint and Near Mint.
    expect(lenderReachesListing({ condition: "Mint" }, [boxed({ condition: "Near Mint" })])).toBe(true);
    // eBay's VG bucket holds Good and Very Good; MySlabs keeps them apart.
    expect(lenderReachesListing({ condition: "Good" }, [boxed({ condition: "Very Good" })])).toBe(true);
    expect(lenderReachesListing({ condition: "Excellent" }, [boxed({ condition: "Near Mint" })])).toBe(false);
    expect(lenderReachesListing({ condition: "Poor" }, [boxed({ condition: "Good" })])).toBe(false);
  });

  test("reaches one marketplace's group even when a coarser one has a photo", () => {
    // MySlabs' letter D (Good) has no photo; eBay's VG bucket has the Very Good one.
    expect(
      lenderReachesListing({ condition: "Good" }, [
        boxed({ condition: "Good" }),
        boxed({ condition: "Very Good", hasPhotos: true }),
      ]),
    ).toBe(true);
  });
});
