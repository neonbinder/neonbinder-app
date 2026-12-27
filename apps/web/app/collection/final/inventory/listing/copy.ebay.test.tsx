import { describe, expect, it } from "vitest";
import { EBAY_NO_SHIPPING_SERVICE_REFUSAL } from "@/lib/marketplace/listing-copy";
import {
  EBAY_ORDERS_URL,
  EBAY_SETTINGS_LINK,
  fixIsInEbaySettings,
  heldBackNotice,
  EBAY_SANDBOX_ORDERS_URL,
  PROBLEM_COPY,
  PROBLEM_COPY_READ_ONLY,
  UNMATCHED_CARD,
  ebayOrderUrl,
  orderStatus,
  ordersUrl,
  pausedLineReadOnly,
  problemCardName,
  problemCopy,
  problemCopyReadOnly,
  problemSentence,
  reauthLineReadOnly,
  saleCondition,
  saleItemProblem,
  unmatchedCard,
  unmatchedSale,
} from "./copy";

describe("listing copy, per platform (NEO-415)", () => {
  it("every problem reason has a sentence on every platform, and BSC's are the ones NEO-370 shipped", () => {
    const reasons = Object.keys(problemCopy("bsc"));
    expect(Object.keys(problemCopy("ebay")).sort()).toEqual(reasons.sort());
    expect(PROBLEM_COPY).toEqual(problemCopy("bsc"));
    expect(PROBLEM_COPY.noLink).toBe("BuySportsCards has no match for this card yet, so there's nowhere to list it.");
    expect(PROBLEM_COPY.priceTooHigh).toBe("Priced over the most BuySportsCards takes.");
    expect(PROBLEM_COPY_READ_ONLY).toEqual(problemCopyReadOnly("bsc"));
  });

  it("eBay sentences name eBay, and none promises a BSC-only limit", () => {
    const copy = problemCopy("ebay");
    for (const sentence of Object.values(copy)) expect(sentence).not.toMatch(/BuySportsCards|\$999/);
    expect(copy.noPhoto).toBe("eBay listings need a photo. Add one to a copy of this card and it goes up.");
    // NEO-415: eBay's settings live under Profile → Credentials → eBay; the line says so, never just "your Profile".
    expect(copy.setupIncomplete).toBe("Finish your eBay setup in Profile → Credentials → eBay and this one goes up.");
    expect(copy.missingAspect).toContain("eBay");
    expect(problemCopyReadOnly("ebay").setupIncomplete).toBe("The collector's eBay setup isn't finished.");
    expect(problemCopyReadOnly("ebay").noPhoto).toContain("eBay listings need one");
  });

  it("NEO-535: titleTooLong is NB's hold, said as NB's 80-character limit, never pinned on eBay; the collector's line says it's on us", () => {
    const line =
      "Its title is over the 80-character limit for listings, and we won't chop it. Once we shorten it on our end, it goes up on the next sync.";
    expect(problemCopy("ebay").titleTooLong).toBe(line);
    expect(problemSentence({ reason: "titleTooLong" }, false, "ebay")).toBe(line);
    // A stray detail never changes it.
    expect(problemSentence({ reason: "titleTooLong", detail: "x" }, false, "ebay")).toBe(line);
    expect(problemCopyReadOnly("ebay").titleTooLong).toBe(
      "Its title is over the 80-character limit for listings, so it's held back until it's shortened in the set builder.",
    );
    for (const sentence of [problemCopy("ebay").titleTooLong, problemCopyReadOnly("ebay").titleTooLong]) {
      expect(sentence).not.toMatch(/turned this one down/);
      // The hold is NB's: the sentence never attributes it to the marketplace.
      expect(sentence).not.toMatch(/eBay/);
      // A title edit re-queues the card itself (listingTitleRequeue), so nobody is told to press Sync.
      expect(sentence).not.toMatch(/press Sync/i);
    }
    // NEO-536: only the crew can shorten a title, so the collector is never sent to a set builder they can't open.
    expect(problemCopy("ebay").titleTooLong).not.toMatch(/set builder/i);
    expect(problemCopy("bsc").titleTooLong).not.toMatch(/set builder/i);
    // eBay's 80 is never claimed for another platform.
    for (const sentence of [problemCopy("bsc").titleTooLong, problemCopyReadOnly("bsc").titleTooLong]) {
      expect(sentence).not.toMatch(/80/);
    }
  });

  it.each(["ebay", "myslabs"] as const)(
    "NEO-979: a shared title tells the collector to add words to the copy; the read-only view only states the hold (%s)",
    (platform) => {
      expect(problemSentence({ reason: "sharedTitle" }, false, platform)).toBe(
        "Another copy of this card already lists under this title. Add a few words to this copy and it goes up.",
      );
      expect(problemSentence({ reason: "sharedTitle" }, true, platform)).toBe(
        "Another copy of this card already lists under this title, so this one is held back.",
      );
      expect(problemCopyReadOnly(platform).sharedTitle).toBe(problemSentence({ reason: "sharedTitle" }, true, platform));
    },
  );

  it("NEO-979: a line holding two copies of a 1/1 is told apart, in the tab, the read-only view and the card's line", () => {
    const detail = "stackedOneOfOne";
    expect(problemSentence({ reason: "sharedTitle", detail }, false, "ebay")).toBe(
      "This line holds more than one copy of a 1/1. Set it to 1 and add the other as its own copy.",
    );
    expect(problemSentence({ reason: "sharedTitle", detail }, true, "ebay")).toBe(
      "This line holds more than one copy of a 1/1, so the extra copies are held back.",
    );
    expect(heldBackNotice("sharedTitle", "myslabs", true, "stackedNumbered")).toBe(
      "Held back from MySlabs: this line holds more than one copy of a numbered card. Set it to 1 and add the other as its own copy.",
    );
  });

  it("missingAspect names the detail the server gave, and says eBay", () => {
    expect(problemSentence({ reason: "missingAspect", detail: "Team, Set" }, false, "ebay")).toBe(
      "eBay wants this card's Team, Set, and we don't have it yet, so it's held back.",
    );
    expect(problemSentence({ reason: "missingAspect" }, false, "ebay")).toBe(problemCopy("ebay").missingAspect);
    expect(problemSentence({ reason: "missingAspect", detail: "   " }, false, "ebay")).toBe(problemCopy("ebay").missingAspect);
  });

  it("NEO-569: noLeague says eBay needs a league and that the crew sets it once reported; the admin reads where to set it", () => {
    // Inventory's Sync status has no Report: the sentence says where it is.
    expect(problemCopy("ebay").noLeague).toBe(
      "eBay listings need a league, and this card doesn't have one yet. Report it from Sync status on your dashboard and our crew sets it.",
    );
    expect(problemSentence({ reason: "noLeague" }, false, "ebay")).toBe(problemCopy("ebay").noLeague);
    expect(problemSentence({ reason: "noLeague" }, false, "ebay", "inventory")).toBe(problemCopy("ebay").noLeague);
    // The dashboard's Sync status has the Report button right there.
    expect(problemSentence({ reason: "noLeague" }, false, "ebay", "dashboard")).toBe(
      "eBay listings need a league, and this card doesn't have one yet. Report it and our crew sets it.",
    );
    // Every other reason reads the same on both surfaces.
    for (const reason of Object.keys(problemCopy("ebay")) as Array<keyof ReturnType<typeof problemCopy>>) {
      if (reason === "noLeague") continue;
      expect(problemSentence({ reason }, false, "ebay", "dashboard")).toBe(problemSentence({ reason }, false, "ebay"));
    }
    expect(problemSentence({ reason: "noLeague" }, true, "ebay", "dashboard")).toBe(problemCopyReadOnly("ebay").noLeague);
    // The admin is the one who can fix it, so the read-only line says where.
    expect(problemSentence({ reason: "noLeague" }, true, "ebay")).toBe(
      "No league on this card yet, and eBay listings need one. Pick it in the card's panel.",
    );
    // No detail rides on it.
    expect(problemSentence({ reason: "noLeague", detail: "MLB" }, false, "ebay")).toBe(problemCopy("ebay").noLeague);
    expect(heldBackNotice("noLeague", "ebay")).toBe(
      "Held back from eBay: listings there need a league, and this card doesn't have one yet. Report it and our crew sets it.",
    );
    // With no crew to report to beside it (the logged-out demo), the panel says where Report is.
    expect(heldBackNotice("noLeague", "ebay", false)).toBe(
      "Held back from eBay: listings there need a league, and this card doesn't have one yet. Report it from Sync status on your dashboard and our crew sets it.",
    );
    expect(heldBackNotice("noPrice", "ebay", false)).toBe(heldBackNotice("noPrice", "ebay"));
  });

  it("a rejected row's detail follows \"Reason:\", the same everywhere, never as a quote from the platform", () => {
    // EBAY_CARD_REJECTED (convex/listingDrainEbay.ts) and BSC's rejectedPushDetail are both NB-written.
    const ebay = "Its photos didn't go through. Check them on the card, then press Sync.";
    expect(problemSentence({ reason: "rejected", detail: ebay }, false, "ebay")).toBe(`eBay turned this one down. Reason: ${ebay}`);
    const bsc = "NeonBinder sent 3 for Near Mint, but the listing didn't take it.";
    expect(problemSentence({ reason: "rejected", detail: bsc }, false, "bsc")).toBe(`BuySportsCards turned this one down. Reason: ${bsc}`);
    for (const platform of ["ebay", "bsc"] as const) {
      expect(problemSentence({ reason: "rejected", detail: "Check the card" }, false, platform)).not.toMatch(/They said|“|”/);
    }
    // A detail with no full stop still ends as a sentence; none at all leaves the reason alone.
    expect(problemSentence({ reason: "rejected", detail: "Check the card" }, false, "ebay")).toBe(
      "eBay turned this one down. Reason: Check the card.",
    );
    expect(problemSentence({ reason: "rejected" }, false, "ebay")).toBe("eBay turned this one down.");
    expect(problemSentence({ reason: "rejected", detail: "   " }, false, "ebay")).toBe("eBay turned this one down.");
    // Only a refusal carries a Reason: no other reason takes one.
    expect(problemSentence({ reason: "noLink", detail: "x" }, false, "ebay")).not.toMatch(/Reason:/);
  });

  it("eBay's 25007 sentence reads to the collector as theirs and to the admin's read-only view as the collector's (NEO-762)", () => {
    expect(EBAY_NO_SHIPPING_SERVICE_REFUSAL).toBe(
      "No shipping service on the shipping policy this listing uses. Check your shipping policies in Profile → Credentials → eBay, then press Sync.",
    );
    const detail = EBAY_NO_SHIPPING_SERVICE_REFUSAL;
    expect(problemSentence({ reason: "rejected", detail }, false, "ebay")).toBe(`eBay turned this one down. Reason: ${detail}`);
    expect(problemSentence({ reason: "rejected", detail }, false, "ebay", "dashboard")).toBe(`eBay turned this one down. Reason: ${detail}`);
    const readOnly = problemSentence({ reason: "rejected", detail }, true, "ebay");
    expect(readOnly).toBe("eBay turned this one down. Reason: No shipping service on the shipping policy the collector's listing uses.");
    expect(readOnly).not.toMatch(/you picked|press Sync|your/i);
    // Only this one detail: any other refusal reads the same read-only as not.
    expect(problemSentence({ reason: "rejected", detail: "Check the card" }, true, "ebay")).toBe(
      "eBay turned this one down. Reason: Check the card.",
    );
  });

  it("only eBay's 25007 refusal and an unfinished setup have their fix in eBay's settings (NEO-762)", () => {
    expect(EBAY_SETTINGS_LINK).toBe("Open eBay settings");
    expect(fixIsInEbaySettings({ reason: "rejected", detail: EBAY_NO_SHIPPING_SERVICE_REFUSAL })).toBe(true);
    expect(fixIsInEbaySettings({ reason: "rejected", detail: `  ${EBAY_NO_SHIPPING_SERVICE_REFUSAL} ` })).toBe(true);
    expect(fixIsInEbaySettings({ reason: "setupIncomplete" })).toBe(true);
    expect(fixIsInEbaySettings({ reason: "rejected", detail: "It didn't go live." })).toBe(false);
    expect(fixIsInEbaySettings({ reason: "rejected" })).toBe(false);
    expect(fixIsInEbaySettings({ reason: "noPrice", detail: EBAY_NO_SHIPPING_SERVICE_REFUSAL })).toBe(false);
  });

  it("BSC callers that pass no platform still get BSC's sentence", () => {
    expect(problemSentence({ reason: "noLink" })).toBe(PROBLEM_COPY.noLink);
    expect(problemSentence({ reason: "noLink" }, true)).toBe(PROBLEM_COPY_READ_ONLY.noLink);
  });

  it("read-only lines are about the collector, per platform", () => {
    expect(pausedLineReadOnly("ebay")).toBe("eBay is on a break. Changes wait here and go up when it's back.");
    expect(reauthLineReadOnly("ebay")).toBe("The eBay connection ran out, so nothing goes up until the collector connects again.");
    expect(reauthLineReadOnly("bsc")).toContain("sign-in ran out");
  });

  it("an unmatched card says 'An eBay' and 'A BuySportsCards'", () => {
    expect(unmatchedCard("ebay")).toBe("An eBay card we can't match");
    expect(unmatchedCard("bsc")).toBe("A BuySportsCards card we can't match");
    expect(UNMATCHED_CARD).toBe(unmatchedCard("bsc"));
    expect(problemCardName({ cardNo: undefined, cardLabel: undefined }, "ebay")).toBe("An eBay card we can't match");
  });

  it("eBay order statuses read in plain words, case-insensitively, and an unknown one is tidied", () => {
    expect(orderStatus("NOT_STARTED", "ebay")).toBe("Ready to ship");
    expect(orderStatus("IN_PROGRESS", "ebay")).toBe("Partly shipped");
    expect(orderStatus("FULFILLED", "ebay")).toBe("Shipped");
    expect(orderStatus("FULLY_REFUNDED", "ebay")).toBe("Refunded");
    expect(orderStatus("CANCELED", "ebay")).toBe("Cancelled");
    expect(orderStatus("canceled", "ebay")).toBe("Cancelled");
    expect(orderStatus("PENDING", "ebay")).toBe("Payment pending");
    // BSC's words stay BSC's: SHIPPED is not an eBay word.
    expect(orderStatus("SHIPPED")).toBe("Shipped");
    expect(orderStatus("READY_TO_SHIP")).toBe("Ready to ship");
    expect(orderStatus("NOT_STARTED")).not.toBe("Ready to ship");
  });

  it("an eBay sale line's bucket reads the way eBay's listing says it", () => {
    expect(saleCondition("NM", "ebay")).toBe("Near Mint or better");
    expect(saleCondition("vg", "ebay")).toBe("Very Good");
    expect(saleCondition("PR", "ebay")).toBe("Poor");
    // Not a bucket: tidied like any other word.
    expect(saleCondition("near_mint", "ebay")).toBe("Near mint");
    expect(saleCondition("near_mint")).toBe("Near mint");
  });

  it("sale problems name the platform that sold", () => {
    expect(saleItemProblem({ problem: "linkMismatch", quantity: 1 }, "ebay")).toContain("whose eBay link");
    expect(saleItemProblem({ problem: "oversold", quantity: 3, shortBy: 2 }, "ebay")).toBe(
      "Sold 3 on eBay but only 1 in your boxes. We took that one; 2 more need a look.",
    );
    expect(saleItemProblem({ problem: "oversold", quantity: 2, shortBy: 2 }, "ebay")).toContain("We took none");
    expect(saleItemProblem({ problem: "oversold", quantity: 1, shortBy: 1 })).toContain("on BuySportsCards");
    expect(saleItemProblem({ quantity: 1 })).toBeNull();
  });

  it("NEO-520: an eBay sale with no card and no title never says card; BuySportsCards keeps its words", () => {
    expect(unmatchedSale("ebay")).toBe("A sale with no title");
    expect(unmatchedSale("ebay")).not.toMatch(/card/i);
    expect(unmatchedSale("bsc")).toBe(unmatchedCard("bsc"));
    expect(unmatchedSale()).toBe(unmatchedCard("bsc"));
  });

  it("NEO-520: an unmatched line says NB didn't list it on eBay, and keeps BuySportsCards' words there", () => {
    const eBay = saleItemProblem({ problem: "unmatched", quantity: 1 }, "ebay");
    expect(eBay).toBe("NeonBinder didn't list this one. Boxes untouched. Pull it by hand.");
    expect(eBay).not.toMatch(/card/i);
    expect(saleItemProblem({ problem: "unmatched", quantity: 1 }, "bsc")).toBe(
      "We couldn't match this to a card in NeonBinder, so your boxes weren't touched. Pull it by hand.",
    );
    expect(saleItemProblem({ problem: "unmatched", quantity: 1 })).toContain("couldn't match this to a card");
  });

  it("order links: one eBay order, and each platform's list, real or sandbox", () => {
    expect(ebayOrderUrl("12-34567-89012")).toBe("https://www.ebay.com/sh/ord/details?orderid=12-34567-89012");
    expect(ebayOrderUrl("12-34567-89012", true)).toBe("https://www.sandbox.ebay.com/sh/ord/details?orderid=12-34567-89012");
    expect(ebayOrderUrl("a b&c=d")).toBe("https://www.ebay.com/sh/ord/details?orderid=a%20b%26c%3Dd");
    expect(ordersUrl("ebay")).toBe(EBAY_ORDERS_URL);
    expect(ordersUrl("ebay", true)).toBe(EBAY_SANDBOX_ORDERS_URL);
    expect(ordersUrl("bsc", true)).toBe(ordersUrl("bsc"));
    expect(ordersUrl("bsc")).not.toContain("ebay");
  });
});

describe("listing copy, MySlabs (NEO-749)", () => {
  it("every problem reason has a sentence, in MySlabs' name, with no BSC limit and no eBay number", () => {
    expect(Object.keys(problemCopy("myslabs")).sort()).toEqual(Object.keys(problemCopy("bsc")).sort());
    for (const sentence of Object.values(problemCopy("myslabs"))) expect(sentence).not.toMatch(/BuySportsCards|eBay|\$999|80-character/);
    expect(problemCopy("myslabs").priceTooHigh).toBe("Priced over the most MySlabs takes.");
    expect(problemCopy("myslabs").noPhoto).toBe("MySlabs listings need a photo. Add one to a copy of this card and it goes up.");
  });

  it("a title over MySlabs' 150 is NB's hold, said with that number", () => {
    expect(problemCopy("myslabs").titleTooLong).toBe(
      "Its title is over the 150-character limit for listings, and we won't chop it. Once we shorten it on our end, it goes up on the next sync.",
    );
  });

  it("a graded copy whose grader MySlabs doesn't take is NB's hold, said in MySlabs' name", () => {
    expect(problemSentence({ reason: "graderNotTaken" }, false, "myslabs")).toBe(
      "MySlabs doesn't take this grading company, so this graded copy is held back.",
    );
    expect(problemCopyReadOnly("myslabs").graderNotTaken).toBe(problemCopy("myslabs").graderNotTaken);
  });

  it("a card MySlabs may already have (NEO-774) says so, and the panel's line names what to check", () => {
    const said =
      "We may have already listed this card on MySlabs, but never heard back. Check your MySlabs listings before you list it again.";
    expect(problemSentence({ reason: "mayBeListed" }, false, "myslabs")).toBe(said);
    expect(problemCopy("myslabs").mayBeListed).toBe(said);
    // The admin's read-only view is about the collector, not to them.
    expect(problemCopyReadOnly("myslabs").mayBeListed).toBe(
      "We may have already listed this card on MySlabs, but never heard back, so it's held back.",
    );
    expect(heldBackNotice("mayBeListed", "myslabs")).toBe(
      "Held back from MySlabs: we may have already listed this card there, but never heard back. Check your MySlabs listings first.",
    );
  });

  it("its connection words are its own: a key, not a sign-in or a connection", () => {
    expect(reauthLineReadOnly("myslabs")).toBe(
      "The MySlabs key stopped working, so nothing goes up until the collector adds it again.",
    );
    expect(reauthLineReadOnly("myslabs")).not.toMatch(/sign-in|connection/);
  });

  it("its orders-page link is not BSC's or eBay's, and an unknown order word reads as itself, tidied", () => {
    expect(ordersUrl("myslabs")).not.toBe(ordersUrl("bsc"));
    expect(ordersUrl("myslabs")).not.toBe(ordersUrl("ebay"));
    expect(orderStatus("SOLD_PAYMENT_PENDING", "myslabs")).toBe("Sold payment pending");
    expect(orderStatus("SHIPPED", "myslabs")).toBe("Shipped");
    expect(orderStatus("PAID", "myslabs")).toBe("Paid");
  });

  it("a sold line it cannot tie to a card is not called a card; its condition is not eBay's bucket word", () => {
    expect(unmatchedSale("myslabs")).toBe(unmatchedSale("ebay"));
    expect(unmatchedSale("myslabs")).not.toBe(unmatchedSale("bsc"));
    expect(saleItemProblem({ problem: "unmatched", quantity: 1 }, "myslabs")).toBe(
      "NeonBinder didn't list this one. Boxes untouched. Pull it by hand.",
    );
    expect(saleCondition("NM", "myslabs")).toBe("Nm");
    expect(saleCondition("NM", "ebay")).toBe("Near Mint or better");
  });
});
