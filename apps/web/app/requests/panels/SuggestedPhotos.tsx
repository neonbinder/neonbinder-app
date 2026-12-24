import { ArrowPathIcon, ExclamationTriangleIcon } from "@heroicons/react/24/outline";

/** One side of a stock photo suggestion, as `catalogPhotos.suggestion` and `review` hand it over. */
export interface SuggestedSide {
  photoId: string;
  side: "front" | "back";
  status: "pending" | "submitted" | "live" | "replaced" | "failed";
  imageUrl?: string;
  thumbUrl?: string;
}

/** A photo to show: the full-size file and its thumbnail. */
interface ShownPhoto {
  imageUrl: string;
  thumbUrl: string;
}

/**
 * A card-shaped frame (2.5 x 3.5 in, so 5/7) at a fixed height, sized before
 * the photo decodes, as the card request review's (`RequestReview.tsx`): a
 * link is never 0 px wide while its image loads. `object-contain` letterboxes
 * a photo that isn't card-shaped.
 */
const FRAME = "flex aspect-[5/7] h-48 max-sm:h-40 overflow-hidden rounded border bg-raised-deep";
const IMAGE = "h-full w-full object-contain text-xs text-ink-3";

const SIDE_WORD = { front: "Front", back: "Back" } as const;

/**
 * NEO-381 — one side of a stock photo, in its frame, with its side named
 * under it. A photo opens full size in a new tab, as every review photo does.
 * A side still being made turns a spinner; one whose render failed says so in
 * the error pink; one no longer served says that. `alt` names the photo for a
 * screen reader and is the link's name, so it differs on every frame a screen
 * shows ("Suggested front", "Stock front now").
 */
export function PhotoFrame({
  side,
  alt,
  photo,
  state = "ready",
  accent = false,
  lazy = false,
}: {
  side: "front" | "back";
  alt: string;
  photo?: ShownPhoto;
  state?: "ready" | "making" | "failed" | "gone";
  /** The suggestion's own frames carry the green edge; the photo they would replace stays neutral. */
  accent?: boolean;
  /** Fetch the thumbnail only as it nears the screen: for a long grid. */
  lazy?: boolean;
}) {
  const edge = accent ? "border-neon-green-text" : "border-rule-strong";
  return (
    <figure className="flex flex-col gap-1">
      {photo && state === "ready" ? (
        <a href={photo.imageUrl} target="_blank" rel="noreferrer" className={`${FRAME} ${edge} focus-outline`}>
          <img src={photo.thumbUrl} alt={alt} loading={lazy ? "lazy" : undefined} className={IMAGE} />
          <span className="sr-only"> (opens in a new tab)</span>
        </a>
      ) : state === "making" ? (
        <div className={`${FRAME} ${edge} flex-col items-center justify-center gap-2 border-dashed p-3 text-center`}>
          <ArrowPathIcon aria-hidden="true" className="h-6 w-6 text-neon-blue-text animate-spin" />
          <span className="text-xs text-ink-2">
            <span className="sr-only">{alt}: </span>Making it…
          </span>
        </div>
      ) : state === "failed" ? (
        <div className={`${FRAME} flex-col items-center justify-center gap-2 border-dashed border-neon-pink-text p-3 text-center`}>
          <ExclamationTriangleIcon aria-hidden="true" className="h-6 w-6 text-neon-pink-text" />
          <span className="text-xs text-neon-pink-text">
            <span className="sr-only">{alt}: </span>Didn&apos;t come out
          </span>
        </div>
      ) : (
        <div className={`${FRAME} border-rule-strong items-center justify-center border-dashed p-3 text-center`}>
          <span className="text-xs text-ink-3">
            <span className="sr-only">{alt}: </span>Not here anymore
          </span>
        </div>
      )}
      <figcaption aria-hidden="true" className="text-xs text-ink-3">
        {SIDE_WORD[side]}
      </figcaption>
    </figure>
  );
}

/** How a suggested side shows: its photo once made, a spinner while it renders, the failure, or gone. */
export function sideState(s: SuggestedSide): "ready" | "making" | "failed" | "gone" {
  if (s.status === "pending") return "making";
  if (s.status === "failed") return "failed";
  return s.imageUrl && s.thumbUrl ? "ready" : "gone";
}

/** Every side the suggestion sent failed to render: nothing left for the crew to approve. */
export function everySideFailed(sides: readonly SuggestedSide[]): boolean {
  return sides.length > 0 && sides.every((s) => s.status === "failed");
}

/** A suggestion's sides in their frames, front first (the server sorts them). */
export function SuggestedSides({
  sides,
  altPrefix,
  label,
  accent = false,
}: {
  sides: readonly SuggestedSide[];
  /** "Suggested", "Your suggested": the start of each frame's name. */
  altPrefix: string;
  label: string;
  accent?: boolean;
}) {
  return (
    <ul aria-label={label} className="flex flex-wrap gap-3">
      {sides.map((s) => (
        <li key={s.photoId}>
          <PhotoFrame
            side={s.side}
            alt={`${altPrefix} ${s.side}`}
            state={sideState(s)}
            accent={accent}
            {...(s.imageUrl && s.thumbUrl ? { photo: { imageUrl: s.imageUrl, thumbUrl: s.thumbUrl } } : {})}
          />
        </li>
      ))}
    </ul>
  );
}
