"""Reading a scanned card pair and working out which version it is (NEO-945).

Three independent pieces, each behind its own route in `app.main`:

- `read_pair`: the printed facts on a card's front and back (Haiku).
- `check_version`: which of a caller's candidate versions the card is, helped
  by up to `MAX_REFERENCES` fronts of other cards already confirmed as one of
  those versions (Haiku or Sonnet, the caller's choice of `TIERS`).
- `border_values`: the median colour of the front's four edge strips. No model.

The prompts, block order, image sizes, effort levels and token ceilings below
were evaluated together. Changing any of them, even a word of a prompt, needs a
fresh run of `scripts/eval_identify.py` first; the unit tests pin them all.

The service reports what it measured and decides nothing: thresholds, the
order versions are listed in and the wording of their labels are the caller's.
Text printed on a card and the labels are data. Neither is ever logged, and a
reply can only ever select a version the caller supplied.
"""

from __future__ import annotations

import base64
import json
import logging
import statistics
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from io import BytesIO
from typing import TYPE_CHECKING, Any

from PIL import Image

from app.classify import anthropic_sdk, get_anthropic_client, response_text

if TYPE_CHECKING:
    import anthropic

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class ModelTier:
    model: str
    effort: str


READ_TIER = ModelTier(model="claude-haiku-5-5", effort="medium")
READ_MAX_TOKENS = 3000

# The only models a version check can run on. Callers name a tier, never a model.
TIERS: dict[str, ModelTier] = {
    "haiku": ModelTier(model="claude-haiku-5-5", effort="high"),
    "sonnet": ModelTier(model="claude-sonnet-5-6", effort="medium"),
}
VERSION_MAX_TOKENS = 6000

CARD_LONG_EDGE = 1600
REFERENCE_LONG_EDGE = 700
MODEL_JPEG_QUALITY = 90

MAX_REFERENCES = 8

# What a version check answers when no supplied version was chosen.
UNSURE = "unsure"

READ_PROMPT = (
    "Read this trading card (front, then back). Reply with one JSON object only:\n"
    '{"card_number":string|null (exactly as printed, with any letter prefix),'
    '"names":[every player or subject name printed],"copyright_year":string|null,'
    '"set_text":string|null (brand, product and series wording printed anywhere),'
    '"insert_title":string|null,"serial":string|null}'
)

VERSION_FRONT_TEXT = "The card to identify. Front:"
VERSION_BACK_TEXT = "Back:"
VERSION_REFERENCE_TEXT = (
    "Reference: a DIFFERENT card confirmed as {key}. Compare finish, border and foil only:"
)
VERSION_PROMPT_HEAD = (
    "This trading card exists in the versions listed below. "
    "Work out which version is in the first two photos.\n"
    "Use printed evidence first: a serial number such as 17/99 "
    "(its second number is the print run), or a parallel word printed on the card. "
    "Then the look: border and foil colour, patterns, chrome or refractor shine, card shape. "
    "A version with a print run normally shows a serial number; "
    "if none is visible, it is probably not that version.\n\nVersions:\n"
)
VERSION_PROMPT_TAIL = (
    '\n\nReply with one JSON object only: {"card_number":string|null,"names":[string],'
    '"copyright_year":string|null,"set_text":string|null,"serial":string|null,'
    '"printed_parallel_word":string|null,"look":short string,'
    '"version":one key above or "unsure","sure":0-100,"runner_up":key|null}'
)

# Border strips on the front resized to `BORDER_SIZE`, as (left, top, right,
# bottom): the left, right, top and bottom sides, 1.5-4% in from the edge.
BORDER_SIZE = (400, 560)
BORDER_BOXES = (
    (6, 60, 16, 500),
    (384, 60, 394, 500),
    (60, 8, 340, 20),
    (60, 540, 340, 552),
)


@dataclass(frozen=True)
class Usage:
    """Tokens billed for one request, a repeated call included."""

    model: str
    input_tokens: int = 0
    output_tokens: int = 0


@dataclass(frozen=True)
class PairRead:
    card_number: str | None
    names: list[str]
    copyright_year: str | None
    set_text: str | None
    insert_title: str | None
    serial: str | None


@dataclass(frozen=True)
class Version:
    """One candidate: the caller's opaque key and the label the model reads."""

    key: str
    label: str


@dataclass(frozen=True)
class Reference:
    """The front of a different card confirmed as the version `key` names."""

    key: str
    image: bytes


@dataclass(frozen=True)
class VersionCheck:
    version: str
    sure: float
    runner_up: str | None
    card_number: str | None
    names: list[str]
    copyright_year: str | None
    set_text: str | None
    serial: str | None
    printed_parallel_word: str | None
    look: str | None


class IdentifyError(RuntimeError):
    """A model call that gave no answer. `usage` is what it cost anyway."""

    def __init__(self, message: str, usage: Usage) -> None:
        super().__init__(message)
        self.usage = usage


class ModelUnavailableError(IdentifyError):
    """Rate limited, overloaded, timed out or unreachable: worth a retry."""


class ModelRejectedError(IdentifyError):
    """The API refused the request; the same request is refused every time."""


class ModelUnparseableError(IdentifyError):
    """Two replies in a row held no JSON object."""


# ── Images ──────────────────────────────────────────────────────────────────


def model_jpeg(image_bytes: bytes, long_edge: int) -> bytes:
    """The JPEG a version check sends for one photo. Never enlarges."""
    with Image.open(BytesIO(image_bytes)) as source:
        image = source.convert("RGB")
    image.thumbnail((long_edge, long_edge))
    out = BytesIO()
    image.save(out, "JPEG", quality=MODEL_JPEG_QUALITY)
    return out.getvalue()


def border_values(image_bytes: bytes) -> list[float]:
    """Median L, A, B of the left, right, top and bottom strips: 12 numbers.

    Values from different photos are compared with each other by the caller, so
    they are returned unrounded and the operations and their order must not
    change: values already stored would stop being comparable.
    """
    with Image.open(BytesIO(image_bytes)) as source:
        image = source.convert("RGB").resize(BORDER_SIZE).convert("LAB")
    pixels = image.load()
    values: list[float] = []
    for left, top, right, bottom in BORDER_BOXES:
        strip = [pixels[x, y] for x in range(left, right, 2) for y in range(top, bottom, 6)]
        values.extend(float(statistics.median(c[channel] for c in strip)) for channel in range(3))
    return values


# ── Requests ────────────────────────────────────────────────────────────────


def _text_block(text: str) -> dict[str, Any]:
    return {"type": "text", "text": text}


def _jpeg_block(jpeg: bytes) -> dict[str, Any]:
    return {
        "type": "image",
        "source": {
            "type": "base64",
            "media_type": "image/jpeg",
            "data": base64.b64encode(jpeg).decode("ascii"),
        },
    }


def build_read_content(front_jpeg: bytes, back_jpeg: bytes) -> list[dict[str, Any]]:
    """The pair read's blocks. The photos go as they are: listing-size JPEGs."""
    return [_jpeg_block(front_jpeg), _jpeg_block(back_jpeg), _text_block(READ_PROMPT)]


def build_version_content(
    front: bytes,
    back: bytes,
    versions: Sequence[Version],
    references: Sequence[Reference],
) -> tuple[list[dict[str, Any]], dict[str, str]]:
    """The version check's blocks, and the caller's key for each prompt key.

    The model sees `V1`, `V2`, ... in the order given rather than the caller's
    opaque keys, which could be long, meaningful or both. References follow the
    order of the version list.
    """
    prompt_keys = {version.key: f"V{i}" for i, version in enumerate(versions, start=1)}
    position = {version.key: i for i, version in enumerate(versions)}
    content = [
        _text_block(VERSION_FRONT_TEXT),
        _jpeg_block(model_jpeg(front, CARD_LONG_EDGE)),
        _text_block(VERSION_BACK_TEXT),
        _jpeg_block(model_jpeg(back, CARD_LONG_EDGE)),
    ]
    for reference in sorted(references, key=lambda r: position[r.key]):
        content.append(_text_block(VERSION_REFERENCE_TEXT.format(key=prompt_keys[reference.key])))
        content.append(_jpeg_block(model_jpeg(reference.image, REFERENCE_LONG_EDGE)))
    listing = "\n".join(f"{prompt_keys[v.key]}: {v.label}" for v in versions)
    content.append(_text_block(VERSION_PROMPT_HEAD + listing + VERSION_PROMPT_TAIL))
    return content, {prompt_key: key for key, prompt_key in prompt_keys.items()}


# ── Replies ─────────────────────────────────────────────────────────────────


def _parse_object(text: str) -> dict[str, Any]:
    """The JSON object in a reply, ignoring anything around it. ValueError if none."""
    return json.loads(text[text.index("{") : text.rindex("}") + 1])


def _text(value: object) -> str | None:
    if isinstance(value, bool) or not isinstance(value, (str, int, float)):
        return None
    return str(value).strip() or None


def _names(value: object) -> list[str]:
    if not isinstance(value, list):
        value = [value]
    return [name for name in map(_text, value) if name]


def _sure(value: object) -> float:
    """0-100, or 0 for anything else, so a malformed value never reads as sure."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return 0.0
    return float(value) if 0 <= value <= 100 else 0.0


def _supplied_key(value: object, keys: dict[str, str]) -> str | None:
    return keys.get(value) if isinstance(value, str) else None


def _pair_read(raw: dict[str, Any]) -> PairRead:
    return PairRead(
        card_number=_text(raw.get("card_number")),
        names=_names(raw.get("names")),
        copyright_year=_text(raw.get("copyright_year")),
        set_text=_text(raw.get("set_text")),
        insert_title=_text(raw.get("insert_title")),
        serial=_text(raw.get("serial")),
    )


def _version_check(raw: dict[str, Any], keys: dict[str, str]) -> VersionCheck:
    return VersionCheck(
        version=_supplied_key(raw.get("version"), keys) or UNSURE,
        sure=_sure(raw.get("sure")),
        runner_up=_supplied_key(raw.get("runner_up"), keys),
        card_number=_text(raw.get("card_number")),
        names=_names(raw.get("names")),
        copyright_year=_text(raw.get("copyright_year")),
        set_text=_text(raw.get("set_text")),
        serial=_text(raw.get("serial")),
        printed_parallel_word=_text(raw.get("printed_parallel_word")),
        look=_text(raw.get("look")),
    )


def _is_retryable(exc: Exception) -> bool:
    """The SDK's own retry rule, applied once its retries are spent."""
    if isinstance(exc, anthropic_sdk().APIStatusError):
        return exc.status_code in (408, 409, 429) or exc.status_code >= 500
    return True


def _ask[T](
    client: anthropic.Anthropic,
    tier: ModelTier,
    max_tokens: int,
    content: list[dict[str, Any]],
    interpret: Callable[[dict[str, Any]], T],
) -> tuple[T, Usage]:
    """Call the model, repeating the same request once if the reply isn't JSON."""
    usage = Usage(model=tier.model)
    for attempt in (1, 2):
        try:
            response = client.messages.create(
                model=tier.model,
                max_tokens=max_tokens,
                output_config={"effort": tier.effort},
                messages=[{"role": "user", "content": content}],
            )
        except Exception as exc:
            # The class and status only: an API message can quote the request.
            retryable = _is_retryable(exc)
            logger.warning(
                "identify: model call failed (%s, status=%s, retryable=%s)",
                type(exc).__name__,
                getattr(exc, "status_code", None),
                retryable,
            )
            failure = ModelUnavailableError if retryable else ModelRejectedError
            raise failure("model call failed", usage) from None
        usage = Usage(
            model=tier.model,
            input_tokens=usage.input_tokens + response.usage.input_tokens,
            output_tokens=usage.output_tokens + response.usage.output_tokens,
        )
        try:
            return interpret(_parse_object(response_text(response))), usage
        except ValueError:
            logger.warning("identify: reply %d held no JSON object", attempt)
    raise ModelUnparseableError("model reply held no JSON object", usage)


def read_pair(
    front_jpeg: bytes, back_jpeg: bytes, *, client: anthropic.Anthropic | None = None
) -> tuple[PairRead, Usage]:
    """Read the printed facts off a card's front and back."""
    return _ask(
        client or get_anthropic_client(),
        READ_TIER,
        READ_MAX_TOKENS,
        build_read_content(front_jpeg, back_jpeg),
        _pair_read,
    )


def check_version(
    content: list[dict[str, Any]],
    keys: dict[str, str],
    *,
    tier: str,
    client: anthropic.Anthropic | None = None,
) -> tuple[VersionCheck, Usage]:
    """Ask which version `build_version_content`'s card is."""
    return _ask(
        client or get_anthropic_client(),
        TIERS[tier],
        VERSION_MAX_TOKENS,
        content,
        lambda raw: _version_check(raw, keys),
    )
