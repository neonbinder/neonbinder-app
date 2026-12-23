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
import email.utils
import json
import logging
import math
import statistics
import time
import unicodedata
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

# One HTTP request may be silent this long, after this long to connect. The
# slowest of 3,000 measured calls took 15 s.
MODEL_TIMEOUT_SECONDS = 45
MODEL_CONNECT_TIMEOUT_SECONDS = 5
# Nothing is sent again, whether the call failed or its reply was unreadable,
# once this long has passed since the first call started. README "Card
# identification" states the worst case.
REPEAT_WINDOW_SECONDS = 60
# The pause before a failed call is sent again: what the API's Retry-After asks,
# or the default. A longer ask is not waited for, because the wait holds a
# worker thread that nothing can cancel.
RETRY_DELAY_SECONDS = 0.5
MAX_RETRY_DELAY_SECONDS = 5

# What this service stores and accepts. Pillow tries every decoder it has unless
# told which to use.
IMAGE_FORMATS = ("JPEG", "PNG", "WEBP")

# The most text kept from one field of a reply, and the most names.
MAX_TEXT_CHARS = 300
MAX_NAMES = 50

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
    """The API or the model refused; the same request is refused every time."""


class ModelNotConfiguredError(IdentifyError):
    """The API refused this service's key. The card is fine, so worth a retry."""


class ModelUnparseableError(IdentifyError):
    """No reply held a whole JSON object."""


# ── Images ──────────────────────────────────────────────────────────────────


def model_jpeg(image_bytes: bytes, long_edge: int) -> bytes:
    """The JPEG a version check sends for one photo. Never enlarges."""
    with Image.open(BytesIO(image_bytes), formats=IMAGE_FORMATS) as source:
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
    with Image.open(BytesIO(image_bytes), formats=IMAGE_FORMATS) as source:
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
    try:
        return json.loads(text[text.index("{") : text.rindex("}") + 1])
    except RecursionError:
        raise ValueError("nested too deeply") from None


def _text(value: object) -> str | None:
    """One clean line of at most `MAX_TEXT_CHARS`, or None.

    JSON can carry characters no response can be encoded with (a lone surrogate)
    and ones a reader never sees, so line breaks and controls become spaces and
    format characters and surrogates are dropped.
    """
    if isinstance(value, bool) or not isinstance(value, (str, int, float)):
        return None
    kept: list[str] = []
    for char in str(value):
        category = unicodedata.category(char)
        if category in ("Cc", "Zl", "Zp"):
            kept.append(" ")
        elif category not in ("Cf", "Cs"):
            kept.append(char)
    return " ".join("".join(kept).split())[:MAX_TEXT_CHARS].rstrip() or None


def _names(value: object) -> list[str]:
    if not isinstance(value, list):
        value = [value]
    return [name for name in map(_text, value) if name][:MAX_NAMES]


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


class _MalformedReplyError(Exception):
    """A 200 whose body is not an API message: a proxy's HTML page, say."""


def _checked_message(response: Any) -> anthropic.types.Message:
    """The response, if it has the parts read here. The SDK does not check."""
    usage = getattr(response, "usage", None)
    tokens = (getattr(usage, "input_tokens", None), getattr(usage, "output_tokens", None))
    content = getattr(response, "content", None)
    if (
        not all(isinstance(count, int) for count in tokens)
        or not isinstance(content, list)
        or not all(isinstance(getattr(block, "text", ""), str) for block in content)
    ):
        raise _MalformedReplyError
    return response


def _call_failure(exc: Exception, usage: Usage) -> IdentifyError:
    """The error for a failed call. Only a `ModelUnavailableError` is worth a retry."""
    # The class and status only: an API message can quote the request.
    status = getattr(exc, "status_code", None)
    logger.warning("identify: model call failed (%s, status=%s)", type(exc).__name__, status)
    if status in (401, 403):
        return ModelNotConfiguredError("model key refused", usage)
    # A 2xx here is a reply the SDK could not make sense of.
    if status is None or status < 300 or status in (408, 409, 429) or status >= 500:
        return ModelUnavailableError("model call failed", usage)
    return ModelRejectedError("model call refused", usage)


def _retry_delay(exc: Exception) -> float:
    """Seconds the API asks to wait, or the default if it names no usable time.

    Reads the headers the SDK does, in its order: `retry-after-ms`, then
    `retry-after` as seconds or an HTTP date.
    """
    headers = getattr(getattr(exc, "response", None), "headers", None) or {}
    after = headers.get("retry-after")
    for read in (
        lambda: float(headers.get("retry-after-ms")) / 1000,
        lambda: float(after),
        lambda: email.utils.mktime_tz(email.utils.parsedate_tz(after)) - time.time(),
    ):
        try:
            seconds = read()
        except (TypeError, ValueError, OverflowError):
            continue
        if not math.isnan(seconds) and seconds > 0:
            return seconds
    return RETRY_DELAY_SECONDS


def _send(
    client: anthropic.Anthropic,
    tier: ModelTier,
    max_tokens: int,
    content: list[dict[str, Any]],
    usage: Usage,
    started: float,
) -> anthropic.types.Message:
    """One model call, sent once more if it failed in a way that may pass.

    The client must not retry by itself: the SDK sleeps for as long as a
    Retry-After asks. `usage` is what earlier calls cost, for the error.
    """
    for last in (False, True):
        try:
            return _checked_message(
                client.messages.create(
                    model=tier.model,
                    max_tokens=max_tokens,
                    output_config={"effort": tier.effort},
                    messages=[{"role": "user", "content": content}],
                )
            )
        except (
            anthropic_sdk().APIError,
            _MalformedReplyError,
            # The API's own body was garbled; not a reply the model wrote.
            json.JSONDecodeError,
            UnicodeDecodeError,
            RecursionError,
        ) as exc:
            failure = _call_failure(exc, usage)
            delay = _retry_delay(exc)
        if last or not isinstance(failure, ModelUnavailableError):
            break
        if delay > MAX_RETRY_DELAY_SECONDS:
            logger.warning("identify: told to wait too long to send the call again")
            break
        if time.monotonic() - started >= REPEAT_WINDOW_SECONDS:
            logger.warning("identify: no time left to send the call again")
            break
        time.sleep(delay)
    raise failure


def _ask[T](
    client: anthropic.Anthropic,
    tier: ModelTier,
    max_tokens: int,
    content: list[dict[str, Any]],
    interpret: Callable[[dict[str, Any]], T],
) -> tuple[T, Usage]:
    """Call the model, repeating the same request once if the reply isn't JSON.

    A refusal or a reply cut off at the token ceiling would only be billed
    again, so neither is repeated. Anything the SDK raises that isn't about the
    call itself (a TypeError, say) is a bug here and is left to surface.
    """
    timeout = anthropic_sdk().Timeout(MODEL_TIMEOUT_SECONDS, connect=MODEL_CONNECT_TIMEOUT_SECONDS)
    client = client.with_options(timeout=timeout, max_retries=0)
    usage = Usage(model=tier.model)
    started = time.monotonic()
    for attempt in (1, 2):
        if attempt == 2 and time.monotonic() - started >= REPEAT_WINDOW_SECONDS:
            logger.warning("identify: no time left to repeat the call")
            break
        response = _send(client, tier, max_tokens, content, usage, started)
        usage = Usage(
            model=tier.model,
            input_tokens=usage.input_tokens + response.usage.input_tokens,
            output_tokens=usage.output_tokens + response.usage.output_tokens,
        )
        if response.stop_reason == "refusal":
            logger.warning("identify: the model refused")
            raise ModelRejectedError("model refused", usage)
        if response.stop_reason == "max_tokens":
            logger.warning("identify: reply %d was cut off", attempt)
            break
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
