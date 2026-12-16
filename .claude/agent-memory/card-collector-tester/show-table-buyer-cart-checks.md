---
name: show-table-buyer-cart-checks
description: Checks for buyer-built carts at a card show (scan-to-stack, pay, dealer confirm) — double pay via Back, oversell shown only after Confirm, receipt lacks order code, seller-facing copy on buyer screens
metadata:
  type: feedback
---

When a buyer builds a cart on their own phone and the dealer confirms later (NEO-831 pass, 2026-12-14):

- After "paid", press Back: if the full stack and Pay button return, a second identical pending sale is one tap away. Dealer then sees twin orders with nothing marking them as repeats.
- Confirm must say BEFORE the click how many cards are already gone; an after-the-fact "N already gone" line means the dealer has already taken the money.
- The buyer's receipt must carry the same order code the dealer's list shows; otherwise a busy table matches by total.
- Read every buyer-sheet string as a buyer: "Visit your profile to add payment information" is seller copy.
- Live price vs printed sticker price: check what the buyer sees after the dealer reprices.

**How to apply:** fastest driver is headless Playwright with a scratch config (see [[local-build-exploratory-driver]]): seller storageState from /testing/sign-in, buyer as a fresh iPhone 13 context opening /s/<token>; tokens come from the support helper that decodes the captured print.
