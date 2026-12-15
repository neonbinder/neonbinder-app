import { useEffect } from "react";
import { useQuery } from "convex/react";
import { useNavigate, useParams } from "react-router";
import { api } from "@/convex/_generated/api";
import { STICKER_TOKEN_RE } from "@/lib/sale/sticker-link";
import { useDocumentTitle } from "@/src/hooks/useDocumentTitle";

/**
 * NEO-831 — the short form of a price sticker's link, `/s/<token>`. It looks
 * up whose sticker this is and replaces itself with that seller's sale page,
 * which takes the card into the buyer's stack (`?sku=`). A replace, so Back
 * never lands on this hop. Every miss (a malformed token, an unknown one, a
 * seller with no public page) reads the same: "No longer for sale".
 *
 * The page ships with both link forms: stickers printed under either keep
 * working whichever form the print settles on (`lib/sale/sticker-link.ts`).
 */
export default function StickerLinkPage() {
  const { token } = useParams<{ token: string }>();
  const navigate = useNavigate();
  const valid = token !== undefined && STICKER_TOKEN_RE.test(token);
  const owner = useQuery(api.inPersonSales.stickerOwner, valid ? { token } : "skip");

  const missed = !valid || owner === null;
  useDocumentTitle(missed ? "No longer for sale" : "Your stack");

  useEffect(() => {
    if (valid && owner) navigate(`/u/${owner.username}/sale?sku=${token}`, { replace: true });
  }, [valid, owner, token, navigate]);

  if (missed) {
    return (
      <div data-theme="dark" className="flex min-h-screen items-center justify-center bg-surface px-6 text-center text-ink">
        <h1 className="text-xl font-semibold">No longer for sale</h1>
      </div>
    );
  }

  return (
    <div data-theme="dark" className="flex min-h-screen items-center justify-center bg-surface">
      <div role="status">
        <span className="sr-only">Loading…</span>
        <div aria-hidden="true" className="h-8 w-8 animate-spin rounded-full border-2 border-ink border-t-transparent" />
      </div>
    </div>
  );
}
