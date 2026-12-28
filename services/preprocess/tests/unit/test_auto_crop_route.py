"""Unit tests for POST /auto-crop (NEO-988).

A stored photo in, the Add Cards crop cascade over it, its two sizes out.
Covers auth, the role rules shared with /process-entry (FAST declines, HEAVY
takes the decline's baseline and skips the fast path), each outcome, the turn,
EXIF, the profile and density carried through, the refusals, the timing line,
and that nothing here ever classifies.

Vision is stubbed and Anthropic raises. Most tests stub `cropper.crop`; the
last group runs the real cascade over a drawn card. No network.
"""

from __future__ import annotations

import base64
import io
import json
import logging
import random

import pytest
from fastapi.testclient import TestClient
from PIL import Image, ImageCms

from app import cropper, timing
from app.classify import ClassifyResult
from app.cropper import CropDeclined, CropResult, quad, scan_meta, tiered
from app.main import RENDER_EDIT_BYTES_MAX_EDGE, app
from app.orient import OrientationResult

client = TestClient(app)

HEADERS = {"x-internal-key": "test-key"}
SRGB = ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB")).tobytes()
BASELINE = {"rotation_degrees": 90, "confidence": 0.75, "text_count": 31}
RED, GREEN, BLUE, WHITE = (255, 0, 0), (0, 255, 0), (0, 0, 255), (255, 255, 255)
NO_CARD = ClassifyResult(players=[], team=None, card_number=None, side=None, raw_text="")


@pytest.fixture(autouse=True)
def _set_internal_key(monkeypatch):
    monkeypatch.setenv("INTERNAL_API_KEY", "test-key")
    monkeypatch.delenv("PREPROCESS_ROLE", raising=False)


@pytest.fixture(autouse=True)
def classify_calls(monkeypatch) -> list[bytes]:
    """Anthropic is never reached, and a call would be seen even if swallowed."""
    calls: list[bytes] = []

    def _boom(image_bytes):
        calls.append(image_bytes)
        raise AssertionError("auto-crop must not classify")

    monkeypatch.setattr(cropper, "classify_card", _boom)
    yield calls
    assert calls == []


@pytest.fixture(autouse=True)
def vision_calls(monkeypatch) -> list[bytes]:
    calls: list[bytes] = []

    def _orient(image_bytes):
        calls.append(image_bytes)
        return OrientationResult(rotation_degrees=0, confidence=1.0, text_count=40)

    monkeypatch.setattr(cropper, "detect_orientation", _orient)
    return calls


@pytest.fixture()
def timing_lines():
    records: list[dict] = []

    class _Handler(logging.Handler):
        def emit(self, record):
            records.append(json.loads(record.getMessage()))

    handler = _Handler()
    timing.timing_logger.addHandler(handler)
    yield records
    timing.timing_logger.removeHandler(handler)


def _quadrants(size=(200, 280)) -> Image.Image:
    """Red top-left, green top-right, blue bottom-right, white bottom-left."""
    w, h = size
    img = Image.new("RGB", size)
    img.paste(RED, (0, 0, w // 2, h // 2))
    img.paste(GREEN, (w // 2, 0, w, h // 2))
    img.paste(BLUE, (w // 2, h // 2, w, h))
    img.paste(WHITE, (0, h // 2, w // 2, h))
    return img


def _encode(img: Image.Image, fmt="JPEG", **save) -> bytes:
    buf = io.BytesIO()
    img.save(buf, format=fmt, **({"quality": 95} if fmt == "JPEG" else {}), **save)
    return buf.getvalue()


PHOTO = _encode(_quadrants((600, 800)))


def _post(image: bytes = PHOTO, *, baseline=None, content_type="image/jpeg", headers=HEADERS):
    data = {}
    if baseline is not None:
        data["baseline"] = baseline if isinstance(baseline, str) else json.dumps(baseline)
    return client.post(
        "/auto-crop",
        files={"image": ("photo.jpg", image, content_type)},
        data=data,
        headers=headers,
    )


def _open(photo: dict) -> Image.Image:
    img = Image.open(io.BytesIO(base64.b64decode(photo["data_b64"])))
    img.load()
    return img


def _corners(img: Image.Image) -> list[tuple[int, int, int]]:
    """The nearest quadrant colour, clockwise from the top left."""
    out = []
    for fx, fy in ((0.25, 0.25), (0.75, 0.25), (0.75, 0.75), (0.25, 0.75)):
        pixel = img.convert("RGB").getpixel((int(fx * img.width), int(fy * img.height)))
        out.append(
            min(
                (RED, GREEN, BLUE, WHITE),
                key=lambda c: sum((a - b) ** 2 for a, b in zip(c, pixel, strict=True)),
            )
        )
    return out


def _result(
    image: bytes, *, source="quad", differ=True, rotation=0, rotated: bytes | None = None
) -> CropResult:
    return CropResult(
        image_bytes=image,
        source=source,
        returned_bytes_differ=differ,
        orientation=OrientationResult(rotation_degrees=rotation, confidence=1.0, text_count=40),
        classification=NO_CARD,
        rotated_bytes=rotated,
    )


@pytest.fixture()
def stub_crop(monkeypatch):
    """Replace the cascade; returns the kwargs of each call."""

    def _install(outcome) -> list[dict]:
        calls: list[dict] = []

        def _crop(**kwargs):
            calls.append(kwargs)
            if isinstance(outcome, Exception):
                raise outcome
            return outcome(kwargs) if callable(outcome) else outcome

        monkeypatch.setattr(cropper, "crop", _crop)
        return calls

    return _install


# ── Auth ────────────────────────────────────────────────────────────────────


@pytest.mark.parametrize("headers", [{}, {"x-internal-key": "wrong"}])
def test_requires_the_internal_key(headers, stub_crop, timing_lines):
    calls = stub_crop(_result(PHOTO))
    assert _post(headers=headers).status_code == 401
    assert calls == []
    assert timing_lines == []


# ── Roles ───────────────────────────────────────────────────────────────────


@pytest.mark.parametrize(
    ("role", "baseline", "expected"),
    [
        ("fast", None, {"escalate_only": True}),
        ("fast", BASELINE, {"escalate_only": True, "baseline": OrientationResult(90, 0.75, 31)}),
        ("heavy", None, {}),
        (
            "heavy",
            BASELINE,
            {"baseline": OrientationResult(90, 0.75, 31), "skip_fast_path": True},
        ),
    ],
)
def test_role_rules(role, baseline, expected, monkeypatch, stub_crop):
    monkeypatch.setenv("PREPROCESS_ROLE", role)
    calls = stub_crop(_result(PHOTO))
    assert _post(baseline=baseline).status_code == 200
    (kwargs,) = calls
    kwargs.pop("timings")
    assert kwargs == {
        "image_bytes": PHOTO,
        "precropped_bytes": None,
        "crop_quality": "fast",
        "read_card": False,
        **expected,
    }


def test_a_fast_decline_round_trips_its_baseline(monkeypatch, stub_crop, timing_lines):
    monkeypatch.setenv("PREPROCESS_ROLE", "fast")
    orient = OrientationResult(rotation_degrees=270, confidence=0.5, text_count=12)
    stub_crop(CropDeclined(reason="fast_path_declined", baseline=orient))
    declined = _post()
    assert declined.status_code == 200
    assert declined.json() == {
        "needs_escalation": True,
        "baseline": {"rotation_degrees": 270, "confidence": 0.5, "text_count": 12},
        "outcome": None,
        "source": None,
        "content_type": None,
        "image": None,
        "thumb": None,
    }
    assert timing_lines[-1]["escalated"] is True

    monkeypatch.setenv("PREPROCESS_ROLE", "heavy")
    calls = stub_crop(_result(PHOTO))
    settled = _post(baseline=declined.json()["baseline"])
    assert settled.json()["needs_escalation"] is False
    assert settled.json()["baseline"] is None
    assert calls[0]["baseline"] == orient
    assert timing_lines[-1]["baseline_supplied"] is True


def test_a_decline_without_a_baseline(monkeypatch, stub_crop):
    monkeypatch.setenv("PREPROCESS_ROLE", "fast")
    stub_crop(CropDeclined(reason="fast_path_declined"))
    body = _post().json()
    assert body["needs_escalation"] is True
    assert body["baseline"] is None


# ── Outcomes ────────────────────────────────────────────────────────────────


def test_cropped_returns_both_sizes(stub_crop):
    stub_crop(_result(_encode(_quadrants((2000, 2800)))))
    body = _post().json()
    assert body["outcome"] == "cropped"
    assert body["source"] == "quad"
    assert body["content_type"] == "image/jpeg"
    for key, want in (("image", (1143, 1600)), ("thumb", (257, 360))):
        photo = body[key]
        opened = _open(photo)
        assert opened.format == "JPEG"
        assert opened.size == want == (photo["width"], photo["height"])
        assert photo["size_bytes"] == len(base64.b64decode(photo["data_b64"]))
        assert _corners(opened) == [RED, GREEN, BLUE, WHITE]


def test_a_small_crop_is_not_enlarged(stub_crop):
    stub_crop(_result(_encode(_quadrants((200, 280)))))
    body = _post().json()
    assert _open(body["image"]).size == (200, 280)


def test_the_cascades_own_turned_bytes_are_used(stub_crop):
    # The winner is a landscape strip; `rotated_bytes` holds other pixels, so
    # seeing them proves the photo is not turned again or re-rendered.
    turned = _encode(_quadrants((280, 400)))
    stub_crop(_result(_encode(Image.new("RGB", (400, 280))), rotation=90, rotated=turned))
    image = _open(_post().json()["image"])
    assert image.size == (280, 400)
    assert _corners(image) == [RED, GREEN, BLUE, WHITE]


def test_a_result_without_turned_bytes_is_turned_here(stub_crop):
    # 90 is counter-clockwise: the top right corner comes to the top left.
    stub_crop(_result(_encode(_quadrants((400, 280))), rotation=90))
    image = _open(_post().json()["image"])
    assert image.size == (280, 400)
    assert _corners(image) == [GREEN, BLUE, WHITE, RED]


@pytest.mark.parametrize("source", ["scan_metadata", "tiered", "frame_content"])
def test_an_upright_identity_is_already_cropped(source, stub_crop):
    stub_crop(_result(PHOTO, source=source, differ=False, rotated=PHOTO))
    body = _post().json()
    assert body["outcome"] == "already_cropped"
    assert body["source"] == source
    assert body["needs_escalation"] is False
    assert body["image"] is body["thumb"] is body["content_type"] is None


def test_an_identity_that_needs_a_turn_is_cropped(stub_crop):
    stub_crop(_result(PHOTO, source="tiered", differ=False, rotation=180))
    body = _post().json()
    assert body["outcome"] == "cropped"
    assert _corners(_open(body["image"])) == [BLUE, WHITE, RED, GREEN]


@pytest.mark.parametrize("rotation", [0, 90])
def test_a_passthrough_is_not_found(rotation, stub_crop, timing_lines):
    stub_crop(_result(PHOTO, source="passthrough", differ=False, rotation=rotation))
    body = _post().json()
    assert body["outcome"] == "not_found"
    assert body["source"] == "passthrough"
    assert body["image"] is body["thumb"] is body["content_type"] is None
    assert timing_lines[-1]["error_code"] is None


# ── What reaches the cascade, and what is carried to the sizes ──────────────


def test_exif_is_baked_in_before_the_cascade(stub_crop):
    exif = Image.Exif()
    exif[0x0112] = 6  # shown turned 90 degrees clockwise
    calls = stub_crop(lambda kwargs: _result(kwargs["image_bytes"]))
    body = _post(_encode(_quadrants((800, 600)), exif=exif)).json()
    with Image.open(io.BytesIO(calls[0]["image_bytes"])) as seen:
        assert seen.size == (600, 800)
        assert seen.getexif().get(0x0112) is None
    image = _open(body["image"])
    assert _corners(image) == [WHITE, RED, GREEN, BLUE]
    assert not image.getexif()


@pytest.mark.parametrize("orientation", [1, 6])
def test_the_photos_profile_and_density_are_kept(orientation, stub_crop):
    # The croppers drop both, so they can only have come from the photo.
    exif = Image.Exif()
    exif[0x0112] = orientation
    stub_crop(_result(_encode(_quadrants((2000, 2800)))))
    photo = _encode(_quadrants((600, 800)), icc_profile=SRGB, dpi=(400, 400), exif=exif)
    body = _post(photo).json()
    image, thumb = _open(body["image"]), _open(body["thumb"])
    assert image.info["icc_profile"] == thumb.info["icc_profile"] == SRGB
    assert image.info["dpi"][0] == pytest.approx(400 * 1143 / 2000, abs=1)
    assert thumb.info["dpi"][0] == pytest.approx(400 * 257 / 2000, abs=1)


def test_a_quarter_turn_swaps_the_density(stub_crop):
    stub_crop(_result(_encode(_quadrants((400, 280))), rotation=90))
    photo = _encode(_quadrants((800, 600)), dpi=(400, 200))
    assert _open(_post(photo).json()["image"]).info["dpi"] == pytest.approx((200, 400), abs=1)


@pytest.mark.parametrize(("fmt", "content_type"), [("WEBP", "image/webp"), ("PNG", "image/png")])
def test_other_photo_types(fmt, content_type, stub_crop):
    stub_crop(lambda kwargs: _result(kwargs["image_bytes"]))
    body = _post(_encode(_quadrants(), fmt), content_type=content_type).json()
    assert _open(body["image"]).format == "JPEG"


# ── Refusals ────────────────────────────────────────────────────────────────


def _assert_refused(response, status_code, error_code, timing_lines):
    assert response.status_code == status_code
    assert set(response.json()) == {"error_code", "detail"}
    assert response.json()["error_code"] == error_code
    (line,) = timing_lines
    assert line["error_code"] == error_code


@pytest.fixture()
def no_crop(stub_crop, vision_calls):
    calls = stub_crop(_result(PHOTO))
    yield
    assert calls == []
    assert vision_calls == []


@pytest.mark.usefixtures("no_crop")
class TestRefusedBeforeTheCascade:
    def test_no_image(self, timing_lines):
        response = client.post(
            "/auto-crop", files={"baseline": (None, json.dumps(BASELINE))}, headers=HEADERS
        )
        _assert_refused(response, 400, "MISSING_IMAGE", timing_lines)

    def test_image_sent_as_text(self, timing_lines):
        response = client.post("/auto-crop", files={"image": (None, "x")}, headers=HEADERS)
        _assert_refused(response, 400, "MISSING_IMAGE", timing_lines)

    def test_empty_image(self, timing_lines):
        _assert_refused(_post(b""), 400, "MISSING_IMAGE", timing_lines)

    def test_over_the_byte_limit(self, monkeypatch, timing_lines):
        monkeypatch.setattr("app.main.MAX_IMAGE_BYTES", 100)
        _assert_refused(_post(), 413, "IMAGE_TOO_LARGE", timing_lines)

    def test_over_the_edge_limit(self, timing_lines):
        photo = _encode(Image.new("RGB", (RENDER_EDIT_BYTES_MAX_EDGE + 1, 10)))
        _assert_refused(_post(photo), 413, "IMAGE_TOO_LARGE", timing_lines)

    def test_over_the_pixel_limit(self, timing_lines):
        photo = _encode(Image.new("1", (9000, 9000)), "PNG")
        response = _post(photo, content_type="image/png")
        _assert_refused(response, 413, "IMAGE_TOO_LARGE", timing_lines)

    def test_wrong_image_type(self, timing_lines):
        response = _post(content_type="image/gif")
        _assert_refused(response, 415, "UNSUPPORTED_MEDIA_TYPE", timing_lines)

    def test_not_multipart(self, timing_lines):
        response = client.post("/auto-crop", json={}, headers=HEADERS)
        _assert_refused(response, 415, "UNSUPPORTED_MEDIA_TYPE", timing_lines)

    def test_malformed_form(self, timing_lines):
        response = client.post(
            "/auto-crop",
            files=[("image", ("a.jpg", PHOTO, "image/jpeg"))] * 2,
            headers=HEADERS,
        )
        _assert_refused(response, 422, "INVALID_REQUEST", timing_lines)

    @pytest.mark.parametrize(
        "baseline",
        [
            "",
            "not json",
            "null",
            "[" * 5000,
            {**BASELINE, "rotation_degrees": 45},
            {**BASELINE, "confidence": 1.5},
            {**BASELINE, "text_count": -1},
            {"rotation_degrees": 0},
        ],
    )
    def test_bad_baseline(self, baseline, timing_lines):
        _assert_refused(_post(baseline=baseline), 422, "INVALID_BASELINE", timing_lines)

    @pytest.mark.parametrize(
        "image",
        [b"side-1", PHOTO[: len(PHOTO) // 2], _encode(_quadrants(), "GIF")],
        ids=["not_an_image", "cut_off", "gif_labelled_jpeg"],
    )
    def test_undecodable(self, image, timing_lines):
        _assert_refused(_post(image), 422, "IMAGE_UNDECODABLE", timing_lines)


def test_a_crop_that_fits_no_size_limit(monkeypatch, stub_crop, timing_lines):
    monkeypatch.setattr("app.copy_photos.MAX_COPY_PHOTO_BYTES", 10)
    stub_crop(_result(PHOTO))
    _assert_refused(_post(), 422, "PHOTO_TOO_LARGE", timing_lines)


def test_a_cascade_failure_is_a_502(stub_crop, timing_lines):
    stub_crop(RuntimeError("vision is down: secret detail"))
    response = _post()
    assert response.status_code == 502
    assert response.json() == {"detail": "preprocess pipeline upstream failure"}
    assert timing_lines[0]["error_code"] == "PIPELINE_UPSTREAM_FAILURE"


def test_an_unexpected_error_is_labelled(monkeypatch, stub_crop, timing_lines):
    def _boom(*_args, **_kwargs):
        raise RuntimeError("bug")

    monkeypatch.setattr("app.main.derive_copy_photos_from_image", _boom)
    stub_crop(_result(PHOTO))
    quiet = TestClient(app, raise_server_exceptions=False)
    response = quiet.post(
        "/auto-crop", files={"image": ("a.jpg", PHOTO, "image/jpeg")}, headers=HEADERS
    )
    assert response.status_code == 500
    assert timing_lines[0]["error_code"] == "INTERNAL_ERROR"


# ── The real cascade ────────────────────────────────────────────────────────


def _card_on_table() -> bytes:
    """A 750x1050 bordered card of noise on a flat dark 1200x1600 frame."""
    card = Image.new("RGB", (750, 1050), (245, 245, 245))
    noise = Image.frombytes("RGB", (65, 95), random.Random(988).randbytes(65 * 95 * 3))
    card.paste(noise.resize((650, 950)), (50, 50))
    frame = Image.new("RGB", (1200, 1600), (24, 26, 30))
    frame.paste(card, (225, 275))
    return _encode(frame)


@pytest.fixture()
def no_strategies(monkeypatch):
    """The model-backed strategies, off: a test that reaches them must say so."""
    monkeypatch.setattr(cropper, "STRATEGY_NAMES", ())


def test_fast_crops_a_card_off_its_background(monkeypatch, vision_calls, timing_lines):
    monkeypatch.setenv("PREPROCESS_ROLE", "fast")
    body = _post(_card_on_table()).json()
    assert (body["outcome"], body["source"]) == ("cropped", "quad")
    assert _open(body["image"]).size == pytest.approx((750, 1050), abs=8)
    assert len(vision_calls) == 2  # the whole photo, then the crop
    (line,) = timing_lines
    assert line["msg"] == "auto_crop_timing"
    assert (line["role"], line["source"], line["index"]) == ("fast", "quad", None)
    assert line["error_code"] is None
    assert line["vision_calls"] == 2
    assert line["classify_ms"] == 0


@pytest.mark.usefixtures("no_strategies")
def test_fast_declines_and_heavy_finishes_with_its_baseline(monkeypatch, vision_calls):
    blank = _encode(Image.new("RGB", (1200, 1200), (90, 90, 90)))
    monkeypatch.setenv("PREPROCESS_ROLE", "fast")
    declined = _post(blank).json()
    assert declined["needs_escalation"] is True
    assert declined["baseline"]["text_count"] == 40
    assert len(vision_calls) == 1

    def _boom(*_args, **_kwargs):
        raise AssertionError("HEAVY must not repeat the fast path")

    for module, name in (
        (scan_meta, "is_card_sized_scan"),
        (tiered, "fast_tiered_verdict"),
        (quad, "quad_crop"),
    ):
        monkeypatch.setattr(module, name, _boom)
    monkeypatch.setenv("PREPROCESS_ROLE", "heavy")
    body = _post(blank, baseline=declined["baseline"]).json()
    assert (body["outcome"], body["source"]) == ("not_found", "passthrough")
    assert len(vision_calls) == 1  # the baseline was reused
