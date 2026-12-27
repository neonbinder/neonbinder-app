import { describe, expect, test } from "vitest";
import {
  canLendPhoto,
  lenderReachesListing,
  pickPhotoCopy,
  pickPhotoHeir,
  type LenderCopy,
} from "./listingPhotoLender";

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
  const aged = (copyId: string, creationTime: number, hasPhotos = true, condition: LenderCopy["condition"] = "Near Mint") => ({
    copyId,
    homeId: "h",
    creationTime,
    hasPhotos,
    condition,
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

  test("a lender needs the exact condition of a boxed copy in the group", () => {
    const boxedCopies = [aged("a", 1, false)];
    const mint = aged("mint", 1, true, "Mint");
    expect(pickPhotoCopy(boxedCopies, [mint])).toBeNull();
    expect(pickPhotoCopy(boxedCopies, [mint, aged("nm", 9_000_000_000)])).toBe("nm");
    // A boxed Mint copy in the same group: the Mint lender's condition is now one of theirs.
    expect(pickPhotoCopy([...boxedCopies, aged("b", 2, false, "Mint")], [mint])).toBe("mint");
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

  test("another condition never, however a marketplace groups them", () => {
    // eBay's NM bucket and MySlabs' letter A hold Mint and Near Mint.
    expect(lenderReachesListing({ condition: "Mint" }, [boxed({ condition: "Near Mint" })])).toBe(false);
    // eBay's VG bucket holds Good and Very Good.
    expect(lenderReachesListing({ condition: "Good" }, [boxed({ condition: "Very Good" })])).toBe(false);
    expect(lenderReachesListing({ condition: "Excellent" }, [boxed({ condition: "Near Mint" })])).toBe(false);
  });

  test("a mixed group: the lender's own condition is boxed", () => {
    expect(
      lenderReachesListing({ condition: "Mint" }, [boxed({ condition: "Near Mint" }), boxed({ condition: "Mint" })]),
    ).toBe(true);
  });

  test("reaches the exact condition's group even when a wider one has a photo", () => {
    // BSC's vintage sheet for Good has no photo; eBay's VG bucket has the Very Good one.
    expect(
      lenderReachesListing({ condition: "Good" }, [
        boxed({ condition: "Good" }),
        boxed({ condition: "Very Good", hasPhotos: true }),
      ]),
    ).toBe(true);
  });
});

describe("pickPhotoHeir (NEO-973)", () => {
  const line = (copyId: string, creationTime: number, over: Partial<LenderCopy> = {}) => ({
    ...boxed(over),
    copyId,
    homeId: "h",
    creationTime,
  });

  test("the oldest boxed copy of that condition", () => {
    expect(pickPhotoHeir([line("new", 3e8), line("old", 1e8)], "Near Mint")).toBe("old");
  });

  test("nobody while a copy of that condition left has photos, boxed or lending", () => {
    expect(pickPhotoHeir([line("a", 1e8), line("b", 2e8, { hasPhotos: true })], "Near Mint")).toBeNull();
    expect(pickPhotoHeir([line("a", 1e8), line("l", 2e8, { homeIsBox: false, hasPhotos: true })], "Near Mint")).toBeNull();
  });

  test("photos in another condition, or on a slab, don't count", () => {
    const others = [
      line("m", 1e8, { condition: "Mint", hasPhotos: true }),
      line("g", 1e8, { graded: true, hasPhotos: true }),
    ];
    expect(pickPhotoHeir([...others, line("a", 2e8)], "Near Mint")).toBe("a");
  });

  test("never another condition, a slab, a copy outside the listed boxes or an empty line", () => {
    const lines = [
      line("m", 1e8, { condition: "Mint" }),
      line("g", 1e8, { graded: true }),
      line("b", 1e8, { homeIsBox: false }),
      line("z", 1e8, { quantity: 0 }),
    ];
    expect(pickPhotoHeir(lines, "Near Mint")).toBeNull();
  });
});

// Jason: "we should not use one serial numbered photo for a different listing.
// We should however keep it as a stock photo."
describe("a serial-numbered copy (NEO-973)", () => {
  const serialNumber = "12/99";
  const aged = (copyId: string, creationTime: number, over: Partial<LenderCopy> = {}) => ({
    ...boxed(over),
    copyId,
    homeId: "h",
    creationTime,
  });

  test("never lends", () => {
    expect(canLendPhoto(binder({ serialNumber }))).toBe(false);
  });

  test("never borrows: a lender needs a boxed copy of its condition with no serial number", () => {
    const lender = aged("lender", 1, { homeIsBox: false, hasPhotos: true });
    expect(pickPhotoCopy([aged("a", 2, { serialNumber })], [lender])).toBeNull();
    expect(pickPhotoCopy([aged("a", 2, { serialNumber }), aged("b", 3, { condition: "Mint" })], [lender])).toBeNull();
    expect(pickPhotoCopy([aged("a", 2, { serialNumber }), aged("b", 3)], [lender])).toBe("lender");
  });

  test("boxed copies of one listing still share its photo", () => {
    expect(pickPhotoCopy([aged("a", 1), aged("b", 2, { serialNumber, hasPhotos: true })], [])).toBe("b");
  });

  test("is never given a departed copy's photos", () => {
    expect(pickPhotoHeir([aged("a", 1, { serialNumber })], "Near Mint")).toBeNull();
    expect(pickPhotoHeir([aged("a", 1, { serialNumber }), aged("b", 2)], "Near Mint")).toBe("b");
  });

  test("its photo supplies nothing to another copy, wherever it lives, so another still takes them", () => {
    const serialLender = aged("s", 1, { homeIsBox: false, hasPhotos: true, serialNumber });
    expect(pickPhotoHeir([serialLender, aged("b", 2)], "Near Mint")).toBe("b");
    // NEO-979: boxed, it lists by itself, so the plain copy beside it has nothing to show.
    expect(pickPhotoHeir([aged("s", 1, { hasPhotos: true, serialNumber }), aged("b", 2)], "Near Mint")).toBe("b");
  });

  test("a lender reaches only a condition with a boxed copy that may borrow", () => {
    const lender = { condition: "Near Mint" as const };
    expect(lenderReachesListing(lender, [boxed({ serialNumber })])).toBe(false);
    expect(lenderReachesListing(lender, [boxed({ serialNumber }), boxed()])).toBe(true);
    // NEO-979: the serial copy's photo is its own listing's, so the plain one still borrows.
    expect(lenderReachesListing(lender, [boxed({ serialNumber, hasPhotos: true }), boxed()])).toBe(true);
    expect(lenderReachesListing(lender, [boxed({ serialNumber }), boxed({ hasPhotos: true })])).toBe(false);
  });
});

// NEO-979: a raw 1/1 with no serial number written is as distinct, which only
// the card's print run says (`distinct`, set where the lines are read).
describe("a 1/1 with no serial number (NEO-979)", () => {
  const aged = (copyId: string, creationTime: number, over: Partial<LenderCopy> = {}) => ({
    ...boxed(over),
    copyId,
    homeId: "h",
    creationTime,
  });
  const distinct = true;

  test("never lends and never borrows", () => {
    expect(canLendPhoto(binder({ distinct }))).toBe(false);
    const lender = aged("lender", 1, { homeIsBox: false, hasPhotos: true });
    expect(pickPhotoCopy([aged("a", 2, { distinct })], [lender])).toBeNull();
  });

  test("is never given a departed copy's photos, and its own photo serves no other", () => {
    expect(pickPhotoHeir([aged("a", 1, { distinct })], "Near Mint")).toBeNull();
    expect(pickPhotoHeir([aged("a", 1, { distinct }), aged("b", 2)], "Near Mint")).toBe("b");
    expect(pickPhotoHeir([aged("a", 1, { distinct, hasPhotos: true }), aged("b", 2)], "Near Mint")).toBe("b");
  });

  test("no lender reaches it", () => {
    expect(lenderReachesListing({ condition: "Near Mint" }, [boxed({ distinct })])).toBe(false);
  });
});
