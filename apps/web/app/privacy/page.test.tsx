import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import PrivacyPage, { PRIVACY_CONTACT_EMAIL } from "./page";

/**
 * NEO-421 — the public privacy policy renders signed out with no backend.
 * Convex and Clerk are mocked empty, so any use of either would throw.
 */
vi.mock("convex/react", () => ({}));
vi.mock("@clerk/clerk-react", () => ({}));

afterEach(cleanup);

function renderPrivacy() {
  render(
    <MemoryRouter initialEntries={["/privacy"]}>
      <Routes>
        <Route path="/privacy" element={<PrivacyPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe("PrivacyPage", () => {
  it("renders without Convex, with a single h1 'Privacy Policy'", () => {
    renderPrivacy();
    const h1s = screen.getAllByRole("heading", { level: 1 });
    expect(h1s).toHaveLength(1);
    expect(h1s[0].textContent).toBe("Privacy Policy");
  });

  it("names the contact address and links to it by email", () => {
    expect(PRIVACY_CONTACT_EMAIL).toBe("support@neonbinder.io");
    renderPrivacy();
    const contact = within(screen.getByRole("region", { name: "Contact us" }));
    const link = contact.getByRole("link", { name: "support@neonbinder.io" });
    expect(link.getAttribute("href")).toBe("mailto:support@neonbinder.io");
  });

  it("shows the last-updated date", () => {
    renderPrivacy();
    expect(screen.getByText("December 31, 2026").getAttribute("datetime")).toBe("2026-12-31");
  });

  it("says what a buyer with the link and an order number sees, and that a linked order joins the label's address (NEO-800)", () => {
    renderPrivacy();
    const labels = screen;
    expect(labels.getByText(/types the number of an order linked to it sees that order.s cards/)).toBeTruthy();
    expect(
      labels.getByText(/For a card NeonBinder couldn.t match, they see the listing.s own title and description of it instead\. They never see prices\./),
    ).toBeTruthy();
    expect(labels.queryByText(/and nothing else/)).toBeNull();
    // The old "nothing else" closing the scan-page line is gone: it was no longer all they see.
    expect(labels.queryByText(/may load from a web address you chose\), nothing else/)).toBeNull();
    expect(screen.getByText(/the order is joined to the address on that label, which you typed in yourself/)).toBeTruthy();
  });

  it("says a scan cropped by hand is read again by the same services (NEO-481)", () => {
    renderPrivacy();
    expect(
      screen.getByText(/If you turn or crop a scan by hand before you save its card, the new crop is read again the same way\./),
    ).toBeTruthy();
  });

  it("says card photos are used for others only when shared, and what sharing does (NEO-976)", () => {
    renderPrivacy();
    const collect = within(screen.getByRole("region", { name: "What we collect" }));
    collect.getByRole("heading", { level: 3, name: "Photos you share as stock photos" });
    const text = collect
      .getByRole("heading", { level: 3, name: "Photos you share as stock photos" })
      .parentElement!.textContent!.replace(/\s+/g, " ");
    expect(text).toContain("only if you choose to share them. Sharing is off unless you say yes");
    expect(text).toContain('The one exception is a photo you send us for a card, as "Requests to our crew" explains.');
    expect(text).toContain("both from your scans and the ones you add by hand.");
    expect(text).toContain("the stock photo everyone sees for that card");
    expect(text).toContain("used to work out which version a scanned card is.");
    expect(text).toContain("Any serial number on your card can be seen in it. Graded cards are not used.");
    expect(text).toContain("admins can take any of them down or stop them being used for matching.");
    expect(text).toContain("Sharing covers card photos you add from then on, plus the run you're in when you say yes.");
    expect(text).toContain(
      "If you move a copy to another version while sharing is on, its scans can be used for the new card, even older ones.",
    );
    // Reading a card's version happens to every scan, so it is said with the card photos, not here.
    expect(text).not.toContain("Anthropic");
    const cardPhotos = collect
      .getByRole("heading", { level: 3, name: "Card photos" })
      .parentElement!.textContent!.replace(/\s+/g, " ");
    expect(cardPhotos).toContain("To check a card's version, our image service reads it with Anthropic's Claude.");
    expect(text).toContain("copies still waiting for an admin are deleted.");
    expect(text).toContain("stay, even if you turn sharing off, remove your own photo or sell the card.");
    // The private comparing of every saved front is gone.
    expect(screen.queryByText(/compared privately/)).toBeNull();
    expect(screen.queryByText(/ends that use/)).toBeNull();
  });

  it("says a photo sent with a card request or suggested for a card may become its stock photo (NEO-976)", () => {
    renderPrivacy();
    const text = screen
      .getByRole("heading", { level: 3, name: "Requests to our crew" })
      .parentElement!.textContent!.replace(/\s+/g, " ");
    expect(text).toContain(
      "one you send with a card request, or suggest for a card, may also become that card's stock photo. Then everyone can see it, and it helps match other collectors' cards.",
    );
  });

  it("says shared stock photos are kept, and where to turn sharing off (NEO-976)", () => {
    renderPrivacy();
    screen.getByText(/Stock photos made from photos you shared are separate copies and stay\./);
    const choices = within(screen.getByRole("region", { name: "Your choices" }));
    choices.getByText("Turn sharing your card photos as stock photos on or off in your profile settings.");
  });

  it("says a sold or removed copy's photos can go on another copy, and what removing one there leaves (NEO-973)", () => {
    renderPrivacy();
    const collect = within(screen.getByRole("region", { name: "What we collect" }));
    const text = collect.getByText(/its photos can also go on another copy/).textContent!.replace(/\s+/g, " ");
    expect(text).toContain(
      "If you sell or remove a copy, its photos can also go on another copy of the same card in the same condition, if there's no other photo NeonBinder can use for it.",
    );
    expect(text).toContain(
      "These photos, scanned or added yourself, can go on your marketplace listings for that card, including when another copy of it in the same condition is the one for sale.",
    );
    const sold = collect.getByText(/its photos stay with the sale/).textContent!.replace(/\s+/g, " ");
    expect(sold).toContain(
      "If that photo also moved to another copy, removing it there leaves the one kept with the sale.",
    );
  });

  it("covers eBay and lets the visitor jump to each section", () => {
    renderPrivacy();
    screen.getByRole("heading", { level: 2, name: "eBay" });
    const nav = within(screen.getByRole("navigation", { name: "Policy sections" }));
    expect(nav.getByRole("link", { name: "eBay" }).getAttribute("href")).toBe("#ebay");
  });

  it("says eBay's paid and shipped order notices are only a cue to read orders, and are not kept (NEO-1118, NEO-1124)", () => {
    renderPrivacy();
    const section = within(screen.getByRole("region", { name: "eBay" }));
    section.getByText(
      /hear from eBay when an order on your account is paid or marked shipped\. We use that only as\s+a cue to read your orders, and we don.t keep what eBay sent;/,
    );
  });

  it("covers MySlabs: the pasted key lives in Secret Manager, no buyer data is kept, and Disconnect forgets the key (NEO-749)", () => {
    renderPrivacy();
    const nav = within(screen.getByRole("navigation", { name: "Policy sections" }));
    expect(nav.getByRole("link", { name: "MySlabs" }).getAttribute("href")).toBe("#myslabs");
    const section = within(screen.getByRole("region", { name: "MySlabs" }));
    section.getByRole("heading", { level: 2, name: "MySlabs" });
    section.getByText(/private webhook address/);
    section.getByText(/delete\s+the stored key/);
    const connections = within(screen.getByRole("region", { name: "What we collect" }));
    connections.getByText(/You copy an API key from your own MySlabs account/);
    connections.getByText(/Those sessions, tokens and keys live in Google Cloud Secret Manager/);
    connections.getByText(/None of the\s+buyer.s details are kept\./);
  });

  it("says a set checklist file stays in the browser and never reaches a marketplace", () => {
    renderPrivacy();
    const collect = within(screen.getByRole("region", { name: "What we collect" }));
    collect.getByRole("heading", { level: 3, name: "Set checklists" });
    collect.getByText(/the file itself is never uploaded/);
    collect.getByText(/never sent to a marketplace/);
  });

  it("says a set checklist stays until it is replaced or removed, and one left half-added goes after an hour", () => {
    renderPrivacy();
    screen.getByText(/A set.s checklist stays until an admin replaces or removes it/);
    screen.getByText(/one left half-added for an hour is deleted too/);
  });

  it("says it keeps the tracking number a marketplace reports for an order (NEO-810)", () => {
    renderPrivacy();
    expect(screen.getByText(/We keep the tracking number a marketplace reports for an order\./)).toBeTruthy();
  });

  it("says what a price sticker's public link shows, that it ignores private for-sale, and how it ends (NEO-831)", () => {
    renderPrivacy();
    const collect = within(screen.getByRole("region", { name: "What we collect" }));
    collect.getByRole("heading", { level: 3, name: "Price stickers and in-person sales" });
    collect.getByText(/Printing a price sticker gives that card a public link/);
    collect.getByText(/its current price in whole dollars and how many you\s+have, even when your for-sale cards are private/);
    collect.getByText(/a scan just says .No longer for sale./);
    const choices = within(screen.getByRole("region", { name: "Your choices" }));
    choices.getByText(/Make your trade shelf or for-sale cards private from your public profile settings\. A card\s+you.ve printed a price sticker for stays visible to anyone with its sticker.s link\s+until it.s no longer for sale\./);
  });

  it("says a buyer needs no account, the stack stays in their browser and the camera video never leaves the device (NEO-831)", () => {
    renderPrivacy();
    screen.getByText(/A buyer needs no account\. The stack of cards they scan is kept in their own browser/);
    screen.getByText(/the video is never sent to us or stored/);
  });

  it("says what a recorded in-person sale keeps, that no buyer details are kept and payment is not in NeonBinder (NEO-831)", () => {
    renderPrivacy();
    screen.getByText(/the payment method they chose, the time, a short order code and a random cart code/);
    screen.getByText(/We never ask for or keep a buyer.s name or contact details\./);
    screen.getByText(/never in NeonBinder\./);
    screen.getByText(/One you don.t\s+confirm is deleted after 24 hours\./);
  });

  it("says what the server logs hold, that Axiom keeps them and for how long (NEO-1150)", () => {
    renderPrivacy();
    const analytics = within(screen.getByRole("region", { name: "Analytics and error reports" }));
    const text = analytics.getByText(/Our servers also keep logs/).textContent!.replace(/\s+/g, " ");
    expect(text).toContain("which function ran, how long it took and whether it failed. A log can include your account id.");
    // Never an absolute promise: an error can quote what it refused.
    expect(text).toContain(
      "Logs aren't meant to hold your name, email, addresses or a buyer's details, though once in a while an error can quote the data it refused.",
    );
    const sharing = within(screen.getByRole("region", { name: "Who we share it with" }));
    const axiom = sharing.getByText("Axiom").closest("li")!.textContent!.replace(/\s+/g, " ");
    expect(axiom).toBe("Axiom to keep our server logs, so we can track down problems.");
    const keeping = within(screen.getByRole("region", { name: "How long we keep it" }));
    keeping.getByText(/Server logs at Axiom are deleted after 30 days\./);
  });

  it("says the admin AI assistant sets up card sets only and reads no collection, boxes or sales (NEO-928)", () => {
    renderPrivacy();
    screen.getByText(/NeonBinder admins can connect an AI assistant to NeonBinder with their own sign-in/);
    screen.getByText(/none of them read your collection,\s+your boxes or your sales/);
    // Clerk is told that a tool ran, never its inputs or results; feedback is free text.
    screen.getByText(
      /Clerk, our sign-in provider, receives the name, outcome and\s+timing of each tool an assistant runs, which assistant it is, and any feedback the\s+assistant writes, which may describe what it was doing/,
    );
  });
});
