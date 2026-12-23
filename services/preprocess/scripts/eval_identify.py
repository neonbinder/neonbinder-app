"""Score `app.identify` over a labelled folder of card photos (NEO-945).

Runs the pair read and the version check exactly as the service does and prints
one row per card plus totals. Every run makes real, billed Anthropic calls.

The labels file is YAML, with photo paths relative to `--dir`:

    - front: card-1-front.jpg
      back: card-1-back.jpg
      read:                     # optional; only the fields given are scored
        card_number: "25"
        copyright_year: "2020"
        serial: null
      versions:                 # optional; key -> label
        base: "Base"
        gold: "Parallel > Gold (numbered /99)"
      version: gold             # the right key
      references:               # optional; key -> a DIFFERENT card's front
        base: card-7-front.jpg

Versions are shuffled per card with a fixed seed, so their order never hints at
the answer and a rerun asks the same question.

    python scripts/eval_identify.py --dir <folder> --labels <folder>/labels.yaml
    python scripts/eval_identify.py --dir <folder> --labels ... --tier both

Requires ANTHROPIC_API_KEY (environment or .env.local). Images and label files
for real card scans stay out of the repo.
"""

from __future__ import annotations

import argparse
import random
import re
import sys
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import yaml
from dotenv import load_dotenv

REPO_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO_ROOT))
load_dotenv(REPO_ROOT / ".env.local", override=False)

from app import identify  # noqa: E402
from app.copy_photos import COPY_PHOTO_LONG_EDGE, derive_copy_photos  # noqa: E402
from app.imaging import read_raster_size  # noqa: E402

READ_FIELDS = ("card_number", "names", "copyright_year", "set_text", "insert_title", "serial")


@dataclass
class Row:
    name: str
    read: dict[str, bool] = field(default_factory=dict)
    # Per tier: the key chosen, whether it was right, and how sure the model was.
    versions: dict[str, tuple[str, bool, float]] = field(default_factory=dict)
    usages: list[identify.Usage] = field(default_factory=list)
    errors: list[str] = field(default_factory=list)


def _norm(value: Any) -> Any:
    if value is None:
        return None
    if isinstance(value, list):
        return sorted(_norm(v) or "" for v in value)
    return re.sub(r"\s+", " ", str(value)).strip().casefold() or None


def _listing_size(path: Path) -> bytes:
    """The bytes the service would read for this photo from storage."""
    data = path.read_bytes()
    size = read_raster_size(data)
    if data[:3] == b"\xff\xd8\xff" and size is not None and max(size) <= COPY_PHOTO_LONG_EDGE:
        return data
    return derive_copy_photos(data).image


def _evaluate(directory: Path, card: dict[str, Any], tiers: list[str], seed: int) -> Row:
    row = Row(name=str(card["front"]))
    front = _listing_size(directory / card["front"])
    back = _listing_size(directory / card["back"])

    if card.get("read"):
        try:
            read, usage = identify.read_pair(front, back)
            row.usages.append(usage)
            row.read = {k: _norm(getattr(read, k)) == _norm(v) for k, v in card["read"].items()}
        except identify.IdentifyError as exc:
            row.usages.append(exc.usage)
            row.errors.append(f"read:{type(exc).__name__}")

    if card.get("versions"):
        versions = [identify.Version(str(k), str(v)) for k, v in card["versions"].items()]
        random.Random(f"{seed}:{row.name}").shuffle(versions)
        references = [
            identify.Reference(str(k), (directory / path).read_bytes())
            for k, path in (card.get("references") or {}).items()
        ]
        content, keys = identify.build_version_content(front, back, versions, references)
        for tier in tiers:
            try:
                check, usage = identify.check_version(content, keys, tier=tier)
                row.usages.append(usage)
                right = check.version == str(card["version"])
                row.versions[tier] = (check.version, right, check.sure)
            except identify.IdentifyError as exc:
                row.usages.append(exc.usage)
                row.errors.append(f"{tier}:{type(exc).__name__}")
    return row


def _check_labels(cards: Any) -> str | None:
    """What is wrong with the labels file, before any call is paid for."""
    if not isinstance(cards, list) or not cards:
        return "the labels file must be a non-empty list of cards"
    for i, card in enumerate(cards):
        if not isinstance(card, dict) or not card.get("front") or not card.get("back"):
            return f"card {i}: front and back are required"
        if unknown := set(card.get("read") or {}) - set(READ_FIELDS):
            return f"card {i}: unknown read fields {sorted(unknown)}"
        keys = {str(k) for k in card.get("versions") or {}}
        if keys and str(card.get("version")) not in keys:
            return f"card {i}: version must be one of its versions"
        references = {str(k) for k in card.get("references") or {}}
        if not references <= keys or len(references) > identify.MAX_REFERENCES:
            return f"card {i}: at most {identify.MAX_REFERENCES} references, each for a version"
    return None


def main() -> int:
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawTextHelpFormatter
    )
    parser.add_argument("--dir", type=Path, required=True, help="photo directory")
    parser.add_argument("--labels", type=Path, required=True, help="labels YAML")
    parser.add_argument("--tier", choices=[*identify.TIERS, "both"], default="haiku")
    parser.add_argument("--sure", type=float, default=85, help="report accuracy at or above this")
    parser.add_argument("--seed", type=int, default=0, help="version shuffle seed")
    parser.add_argument("--workers", type=int, default=6, help="cards evaluated concurrently")
    args = parser.parse_args()

    cards = yaml.safe_load(args.labels.read_text())
    if problem := _check_labels(cards):
        print(problem)
        return 1
    tiers = list(identify.TIERS) if args.tier == "both" else [args.tier]

    with ThreadPoolExecutor(max_workers=max(1, args.workers)) as pool:
        rows = list(pool.map(lambda c: _evaluate(args.dir, c, tiers, args.seed), cards))

    print("| " + " | ".join(["front", "read misses", *tiers, "errors"]) + " |")
    print("|" + "---|" * (len(tiers) + 3))
    for row in rows:
        cells = [row.name, ", ".join(k for k, ok in row.read.items() if not ok) or "-"]
        for tier in tiers:
            if tier in row.versions:
                chosen, right, sure = row.versions[tier]
                cells.append(f"{chosen} {'ok' if right else 'WRONG'} ({sure:.0f})")
            else:
                cells.append("-")
        cells.append(", ".join(row.errors) or "-")
        print("| " + " | ".join(cells) + " |")

    print()
    for name in READ_FIELDS:
        scored = [row.read[name] for row in rows if name in row.read]
        if scored:
            print(f"read {name}: {sum(scored)}/{len(scored)}")
    for tier in tiers:
        results = [row.versions[tier] for row in rows if tier in row.versions]
        unsure = sum(chosen == identify.UNSURE for chosen, _, _ in results)
        confident = [r for r in results if r[0] != identify.UNSURE and r[2] >= args.sure]
        wrong = sum(not right for _, right, _ in confident)
        print(
            f"version {tier}: right {sum(right for _, right, _ in results)}/{len(results)},"
            f" unsure {unsure}, sure>={args.sure:g}: {len(confident)} with {wrong} wrong"
        )
    for model in sorted({u.model for row in rows for u in row.usages}):
        used = [u for row in rows for u in row.usages if u.model == model]
        tokens_in, tokens_out = (
            sum(getattr(u, f) for u in used) for f in ("input_tokens", "output_tokens")
        )
        print(f"tokens {model}: {tokens_in} in, {tokens_out} out")
    return 0


if __name__ == "__main__":
    sys.exit(main())
