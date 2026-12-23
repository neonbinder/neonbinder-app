"""Unit tests for `app.identify` and its three routes (NEO-945).

The prompts, block order, image sizes, models, effort levels and token ceilings
were evaluated together, so they are pinned here as literals rather than read
back from the module. The model is a real SDK client over a canned transport
(`_fake_anthropic`), so what is asserted is the JSON that would go on the wire;
storage is the real `ObjectStore` over `_fake_gcs`. No network, no credentials.
"""

from __future__ import annotations

import base64
import io
import json
import logging

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from app import identify
from app.copy_photos import derive_copy_photos
from app.jobs.gcs import ObjectStore
from app.jobs.layout import MAX_EDIT_VERSION
from app.main import app
from app.timing import timing_logger
from tests.unit._fake_anthropic import Canned, Failure, real_client, refusal, thinking_then_text
from tests.unit._fake_gcs import FakeStorageClient

client = TestClient(app)

BUCKET = "test-placeholder-bucket"
USER = "user_2abcDEF123"
JOB = "3f2504e0-4f89-11d3-9a0c-0305e82c3301"
HEADERS = {"x-internal-key": "test-key"}
PREFIX = f"placeholders/{USER}/{JOB}/output/"
PAIR = {"job_id": JOB, "user_id": USER, "front_index": 3, "back_index": 4}

READ_PROMPT = """Read this trading card (front, then back). Reply with one JSON object only:
{"card_number":string|null (exactly as printed, with any letter prefix),"names":[every player or subject name printed],"copyright_year":string|null,"set_text":string|null (brand, product and series wording printed anywhere),"insert_title":string|null,"serial":string|null}"""  # noqa: E501

VERSION_PROMPT = """This trading card exists in the versions listed below. Work out which version is in the first two photos.
Use printed evidence first: a serial number such as 17/99 (its second number is the print run), or a parallel word printed on the card. Then the look: border and foil colour, patterns, chrome or refractor shine, card shape. A version with a print run normally shows a serial number; if none is visible, it is probably not that version.

Versions:
V1: Parallel > Gold (numbered /99)
V2: Base
V3: Insert > Stars

Reply with one JSON object only: {"card_number":string|null,"names":[string],"copyright_year":string|null,"set_text":string|null,"serial":string|null,"printed_parallel_word":string|null,"look":short string,"version":one key above or "unsure","sure":0-100,"runner_up":key|null}"""  # noqa: E501

VERSIONS = [
    {"key": "id-gold", "label": "Parallel > Gold (numbered /99)"},
    {"key": "id-base", "label": "Base"},
    {"key": "id-stars", "label": "Insert > Stars"},
]

READ_REPLY = {
    "card_number": "US-25",
    "names": ["Test Player"],
    "copyright_year": "2020",
    "set_text": "Example Series One",
    "insert_title": None,
    "serial": "17/99",
}
VERSION_REPLY = {
    "card_number": "US-25",
    "names": ["Test Player"],
    "copyright_year": "2020",
    "set_text": "Example Series One",
    "serial": "17/99",
    "printed_parallel_word": None,
    "look": "gold border",
    "version": "V1",
    "sure": 92,
    "runner_up": "V2",
}


def _encoded(size=(1143, 1600), color="navy", fmt="JPEG") -> bytes:
    out = io.BytesIO()
    Image.new("RGB", size, color=color).save(out, format=fmt)
    return out.getvalue()


FRONT = _encoded(color="navy")
BACK = _encoded(color="maroon")
FRONT_EDIT = _encoded((1200, 1600), "gold")
BACK_EDIT = _encoded((1200, 1600), "purple")


@pytest.fixture(autouse=True)
def _env(monkeypatch):
    monkeypatch.setenv("INTERNAL_API_KEY", "test-key")
    monkeypatch.setenv("GCS_PLACEHOLDER_BUCKET", BUCKET)


@pytest.fixture()
def gcs(monkeypatch) -> FakeStorageClient:
    fake = FakeStorageClient()
    monkeypatch.setattr("app.main._object_store", ObjectStore(client=fake))
    fake.seed(BUCKET, f"{PREFIX}copy-photos/image/0003.jpg", FRONT, "image/jpeg")
    fake.seed(BUCKET, f"{PREFIX}copy-photos/image/0004.jpg", BACK, "image/jpeg")
    return fake


@pytest.fixture()
def model(monkeypatch):
    """Install canned replies; returns the transport that records requests."""

    def install(*replies):
        replies = [json.dumps(r) if isinstance(r, dict) else r for r in replies]
        fake, transport = real_client(*replies)
        monkeypatch.setattr("app.identify.get_anthropic_client", lambda: fake)
        return transport

    return install


@pytest.fixture()
def timing_lines():
    lines: list[dict] = []

    class Collect(logging.Handler):
        def emit(self, record):
            lines.append(json.loads(record.getMessage()))

    handler = Collect()
    timing_logger.addHandler(handler)
    yield lines
    timing_logger.removeHandler(handler)


def _read(body=None, headers=HEADERS):
    return client.post("/read-card-pair", json=PAIR if body is None else body, headers=headers)


def _check(references=(), headers=HEADERS, **overrides):
    body = {**PAIR, "tier": "haiku", "versions": VERSIONS, "reference_keys": [], **overrides}
    files = [("references", ("r.jpg", data, "image/jpeg")) for data in references]
    # A multipart body even with no files.
    return client.post(
        "/check-version", files=[("request", (None, json.dumps(body))), *files], headers=headers
    )


def _image_bytes(block: dict) -> bytes:
    assert block["type"] == "image"
    assert block["source"]["type"] == "base64"
    assert block["source"]["media_type"] == "image/jpeg"
    return base64.b64decode(block["source"]["data"])


def _image(block: dict) -> Image.Image:
    return Image.open(io.BytesIO(_image_bytes(block)))


class TestReadCardPair:
    def test_request_on_the_wire(self, gcs, model):
        transport = model(READ_REPLY)
        assert _read().status_code == 200
        [body] = transport.bodies
        assert set(body) == {"model", "max_tokens", "output_config", "messages"}
        assert body["model"] == "claude-haiku-5-5"
        assert body["max_tokens"] == 3000
        assert body["output_config"] == {"effort": "medium"}
        [message] = body["messages"]
        front, back, text = message["content"]
        assert message["role"] == "user"
        assert _image_bytes(front) == FRONT
        assert _image_bytes(back) == BACK
        assert text == {"type": "text", "text": READ_PROMPT}

    def test_response(self, gcs, model):
        model(READ_REPLY)
        assert _read().json() == {
            **READ_REPLY,
            "border": identify.border_values(FRONT),
            "usage": {"model": "claude-haiku-5-5", "input_tokens": 1, "output_tokens": 1},
        }
        assert gcs.writes == []

    def test_text_around_the_object_and_thinking_are_ignored(self, gcs, model):
        model(thinking_then_text(f"```json\n{json.dumps(READ_REPLY)}\n``` done"))
        assert _read().json()["card_number"] == "US-25"

    def test_odd_field_types_are_normalised(self, gcs, model):
        model({"card_number": 25, "names": "Solo", "copyright_year": 2020, "serial": " "})
        body = _read().json()
        assert (body["card_number"], body["names"], body["copyright_year"]) == (
            "25",
            ["Solo"],
            "2020",
        )
        assert body["serial"] is None and body["set_text"] is None

    def test_an_entry_without_a_stored_size_gets_one_made(self, gcs, model):
        big = _encoded((2286, 3200), "teal", "PNG")
        del gcs.buckets[BUCKET][f"{PREFIX}copy-photos/image/0003.jpg"]
        gcs.seed(BUCKET, f"{PREFIX}images/0003.png", big, "image/png")
        transport = model(READ_REPLY)
        assert _read().status_code == 200
        sent = _image_bytes(transport.bodies[0]["messages"][0]["content"][0])
        assert sent == derive_copy_photos(big).image
        assert gcs.writes == []


class TestCheckVersion:
    def test_request_on_the_wire(self, gcs, model):
        gcs.seed(BUCKET, f"{PREFIX}copy-photos/image/0003.jpg", _encoded((2000, 2800)))
        transport = model(VERSION_REPLY)
        red, green = _encoded((1000, 1400), "red"), _encoded((500, 700), "green")
        # Sent out of list order: the prompt follows the version list.
        res = _check([green, red], reference_keys=["id-stars", "id-gold"])
        assert res.status_code == 200
        [body] = transport.bodies
        assert set(body) == {"model", "max_tokens", "output_config", "messages"}
        assert body["max_tokens"] == 6000
        content = body["messages"][0]["content"]
        assert [b["type"] for b in content] == ["text", "image"] * 4 + ["text"]
        assert [b["text"] for b in content if b["type"] == "text"] == [
            "The card to identify. Front:",
            "Back:",
            "Reference: a DIFFERENT card confirmed as V1. Compare finish, border and foil only:",
            "Reference: a DIFFERENT card confirmed as V3. Compare finish, border and foil only:",
            VERSION_PROMPT,
        ]
        images = [_image(b) for b in content if b["type"] == "image"]
        assert [i.size for i in images] == [(1143, 1600), (1143, 1600), (500, 700), (500, 700)]
        assert images[2].getpixel((9, 9))[0] > 200  # red: id-gold's
        assert images[3].getpixel((9, 9))[1] > 100  # green: id-stars'
        assert "id-" not in json.dumps([b for b in content if b["type"] == "text"])

    def test_photos_are_encoded_at_quality_90(self):
        source = _encoded((900, 1260), "olive", "PNG")
        expected = io.BytesIO()
        image = Image.open(io.BytesIO(source)).convert("RGB")
        image.thumbnail((700, 700))
        image.save(expected, "JPEG", quality=90)
        assert identify.model_jpeg(source, 700) == expected.getvalue()

    @pytest.mark.parametrize(
        ("tier", "model_id", "effort"),
        [("haiku", "claude-haiku-5-5", "high"), ("sonnet", "claude-sonnet-5-6", "medium")],
    )
    def test_each_tier_has_one_model_and_effort(self, gcs, model, tier, model_id, effort):
        transport = model(VERSION_REPLY)
        res = _check(tier=tier)
        [body] = transport.bodies
        assert (body["model"], body["output_config"]) == (model_id, {"effort": effort})
        assert res.json()["usage"]["model"] == model_id

    def test_response_uses_the_callers_keys(self, gcs, model):
        model(VERSION_REPLY)
        assert _check().json() == {
            **VERSION_REPLY,
            "version": "id-gold",
            "runner_up": "id-base",
            "usage": {"model": "claude-haiku-5-5", "input_tokens": 1, "output_tokens": 1},
        }
        assert gcs.writes == []

    @pytest.mark.parametrize("answer", ["V4", "id-gold", "unsure", "", None, 1, ["V1"]])
    def test_anything_but_a_listed_version_is_unsure(self, gcs, model, answer):
        model({**VERSION_REPLY, "version": answer, "runner_up": answer})
        body = _check().json()
        assert (body["version"], body["runner_up"]) == ("unsure", None)

    @pytest.mark.parametrize(
        ("sure", "expected"),
        [(0, 0), (84.6, 84.6), (100, 100), (101, 0), (-1, 0), ("90", 0), (None, 0), (True, 0)],
    )
    def test_sure_is_kept_exactly_or_dropped(self, gcs, model, sure, expected):
        model({**VERSION_REPLY, "sure": sure})
        assert _check().json()["sure"] == expected

    def test_150_versions_and_8_references_are_accepted(self, gcs, model):
        versions = [{"key": f"k{i}", "label": f"Version {i}"} for i in range(150)]
        transport = model({**VERSION_REPLY, "version": "V150"})
        res = _check([FRONT] * 8, versions=versions, reference_keys=[f"k{i}" for i in range(8)])
        assert res.json()["version"] == "k149"
        assert len(transport.bodies[0]["messages"][0]["content"]) == 4 + 16 + 1


class TestCheckVersionValidation:
    @pytest.mark.parametrize(
        ("overrides", "field"),
        [
            ({"tier": "claude-opus-5-6"}, "tier"),
            ({"tier": None}, "tier"),
            ({"versions": VERSIONS[:1]}, "versions"),
            ({"versions": [{"key": f"k{i}", "label": "x"} for i in range(151)]}, "versions"),
            ({"versions": [VERSIONS[0], VERSIONS[0]]}, "versions"),
            ({"versions": [VERSIONS[0], {"key": "", "label": "x"}]}, "versions.1.key"),
            ({"versions": [VERSIONS[0], {"key": "k" * 129, "label": "x"}]}, "versions.1.key"),
            ({"versions": [VERSIONS[0], {"key": "unsure", "label": "x"}]}, "versions.1.key"),
            ({"versions": [VERSIONS[0], {"key": "k", "label": " "}]}, "versions.1.label"),
            ({"versions": [VERSIONS[0], {"key": "k", "label": "x" * 301}]}, "versions.1.label"),
            ({"versions": [VERSIONS[0], {"key": "k", "label": "x\nV9: y"}]}, "versions.1.label"),
            ({"versions": [VERSIONS[0], {"key": "k", "label": "x\u2028y"}]}, "versions.1.label"),
            ({"reference_keys": ["id-other"]}, "reference_keys"),
            ({"reference_keys": ["id-gold"] * 9}, "reference_keys"),
            ({"front_index": -1}, "front_index"),
        ],
    )
    def test_bad_fields_are_named_and_never_echoed(self, gcs, model, overrides, field):
        transport = model()
        res = _check(**overrides)
        assert res.status_code == 422
        assert res.json() == {"error_code": "INVALID_REQUEST", "detail": f"invalid fields: {field}"}
        assert transport.requests == []

    def test_references_must_match_their_keys(self, gcs, model):
        model()
        res = _check([FRONT], reference_keys=[])
        assert (res.status_code, res.json()["error_code"]) == (422, "INVALID_REQUEST")

    def test_more_than_8_files_are_refused(self, gcs, model):
        model()
        res = _check([b"x"] * 9)
        assert (res.status_code, res.json()["error_code"]) == (422, "INVALID_REQUEST")

    @pytest.mark.parametrize("payload", ["not json", "[]"])
    def test_a_request_that_is_not_an_object(self, gcs, payload):
        res = client.post("/check-version", files=[("request", (None, payload))], headers=HEADERS)
        assert (res.status_code, res.json()["error_code"]) == (422, "INVALID_REQUEST")

    def test_a_missing_request_field(self, gcs):
        res = client.post("/check-version", files=[("other", (None, "x"))], headers=HEADERS)
        assert (res.status_code, res.json()["detail"]) == (422, "request is required")

    def test_a_reference_that_is_not_a_file(self, gcs):
        body = {**PAIR, "tier": "haiku", "versions": VERSIONS, "reference_keys": ["id-gold"]}
        res = client.post(
            "/check-version",
            files=[("request", (None, json.dumps(body))), ("references", (None, "https://x.test"))],
            headers=HEADERS,
        )
        assert (res.status_code, res.json()["error_code"]) == (422, "INVALID_REQUEST")

    def test_json_body_is_415(self, gcs):
        res = client.post("/check-version", json={}, headers=HEADERS)
        assert (res.status_code, res.json()["error_code"]) == (415, "UNSUPPORTED_MEDIA_TYPE")

    @pytest.mark.parametrize(
        ("data", "content_type", "status_code", "error_code"),
        [
            (FRONT, "image/gif", 415, "UNSUPPORTED_MEDIA_TYPE"),
            (b"", "image/jpeg", 400, "INVALID_IMAGE"),
            (b"not an image", "image/jpeg", 422, "IMAGE_UNDECODABLE"),
        ],
    )
    def test_bad_reference_photos(self, gcs, model, data, content_type, status_code, error_code):
        transport = model()
        body = {**PAIR, "tier": "haiku", "versions": VERSIONS, "reference_keys": ["id-gold"]}
        res = client.post(
            "/check-version",
            files=[
                ("request", (None, json.dumps(body))),
                ("references", ("r", data, content_type)),
            ],
            headers=HEADERS,
        )
        assert (res.status_code, res.json()["error_code"]) == (status_code, error_code)
        assert transport.requests == []

    def test_an_oversized_reference_is_413(self, gcs, model, monkeypatch):
        model()
        monkeypatch.setattr("app.main.MAX_IMAGE_BYTES", 10)
        res = _check([FRONT], reference_keys=["id-gold"])
        assert (res.status_code, res.json()["error_code"]) == (413, "IMAGE_TOO_LARGE")


@pytest.mark.parametrize("call", [_read, _check])
class TestSharedFailures:
    def test_auth(self, gcs, call):
        assert call(headers={}).status_code == 401
        assert call(headers={"x-internal-key": "wrong"}).status_code == 401

    def test_bad_identifier(self, gcs, monkeypatch, call):
        monkeypatch.setitem(PAIR, "job_id", "../../other")
        res = call()
        assert (res.status_code, res.json()["error_code"]) == (400, "INVALID_IDENTIFIER")

    def test_unset_bucket(self, gcs, monkeypatch, call):
        monkeypatch.delenv("GCS_PLACEHOLDER_BUCKET")
        res = call()
        assert (res.status_code, res.json()["error_code"]) == (503, "EXTRACT_NOT_CONFIGURED")

    def test_missing_photo(self, gcs, call):
        del gcs.buckets[BUCKET][f"{PREFIX}copy-photos/image/0004.jpg"]
        res = call()
        assert (res.status_code, res.json()["error_code"]) == (404, "OUTPUT_NOT_FOUND")

    def test_storage_failure_is_retryable(self, gcs, monkeypatch, call):
        def boom(*_args, **_kwargs):
            raise RuntimeError("storage down")

        monkeypatch.setattr("app.main._object_store.stat", boom)
        res = call()
        assert (res.status_code, res.json()["error_code"]) == (502, "STORAGE_UNAVAILABLE")

    def test_undecodable_photo_costs_no_model_call(self, gcs, model, call):
        transport = model()
        gcs.seed(BUCKET, f"{PREFIX}copy-photos/image/0004.jpg", b"junk", "image/jpeg")
        res = call()
        assert (res.status_code, res.json()["error_code"]) == (422, "IMAGE_UNDECODABLE")
        assert transport.requests == []

    def test_too_many_pixels(self, gcs, monkeypatch, call):
        monkeypatch.setattr("app.imaging.MAX_IMAGE_PIXELS", 100)
        res = call()
        assert (res.status_code, res.json()["error_code"]) == (413, "OUTPUT_TOO_MANY_PIXELS")

    @pytest.mark.parametrize("status", [408, 409, 429, 500, 503, 529, None])
    def test_retryable_model_failures(self, gcs, model, call, status):
        model(Failure(status))
        res = call()
        assert (res.status_code, res.json()["error_code"]) == (502, "MODEL_UNAVAILABLE")

    @pytest.mark.parametrize("status", [400, 401, 403, 404, 413, 422])
    def test_permanent_model_failures(self, gcs, model, call, status):
        model(Failure(status))
        res = call()
        assert (res.status_code, res.json()["error_code"]) == (422, "MODEL_REJECTED")

    def test_malformed_json_repeats_the_same_request_once(self, gcs, model, call):
        transport = model('{"names": [', READ_REPLY | VERSION_REPLY)
        res = call()
        assert res.status_code == 200
        assert transport.bodies[0] == transport.bodies[1]
        assert res.json()["usage"]["input_tokens"] == 2

    @pytest.mark.parametrize("reply", ["no json here", "{nope}", refusal(), Canned([])])
    def test_two_malformed_replies_are_retryable_and_report_usage(self, gcs, model, call, reply):
        model(reply, reply)
        res = call()
        assert res.status_code == 502
        assert res.json() == {
            "error_code": "MODEL_UNPARSEABLE",
            "detail": "model response unparseable",
            "usage": {"model": "claude-haiku-5-5", "input_tokens": 2, "output_tokens": 2},
        }

    def test_logs_carry_numbers_only(self, gcs, model, call, caplog, timing_lines):
        caplog.set_level(logging.DEBUG)
        model("Test Player {", READ_REPLY | VERSION_REPLY)
        assert call().status_code == 200
        [line] = timing_lines
        assert line["msg"] == "identify_timing"
        assert (line["input_tokens"], line["output_tokens"], line["error_code"]) == (2, 2, None)
        ours = [r.getMessage() for r in caplog.records if r.name.startswith("app")]
        text = json.dumps([line, ours])
        for private in ("Test Player", "US-25", "Example", "Gold", "id-gold", USER, JOB):
            assert private not in text

    def test_a_failure_is_labelled_on_the_timing_line(self, gcs, model, call, timing_lines):
        model(Failure(529))
        call()
        assert [line["error_code"] for line in timing_lines] == ["MODEL_UNAVAILABLE"]


@pytest.mark.parametrize("call", [_read, _check])
class TestEditedSides:
    """A side read from a hand edit `/render-edit` stored."""

    @pytest.fixture(autouse=True)
    def _edits(self, gcs):
        gcs.seed(BUCKET, f"{PREFIX}edits/0003/2/image.jpg", FRONT_EDIT, "image/jpeg")
        gcs.seed(BUCKET, f"{PREFIX}edits/0004/5/image.jpg", BACK_EDIT, "image/jpeg")

    @pytest.mark.parametrize(
        ("edits", "front", "back"),
        [
            ({}, FRONT, BACK),
            ({"front_edit_version": None, "back_edit_version": None}, FRONT, BACK),
            ({"front_edit_version": 2}, FRONT_EDIT, BACK),
            ({"back_edit_version": 5}, FRONT, BACK_EDIT),
            ({"front_edit_version": 2, "back_edit_version": 5}, FRONT_EDIT, BACK_EDIT),
        ],
    )
    def test_each_side_is_read_from_its_own_photo(
        self, gcs, model, monkeypatch, call, edits, front, back
    ):
        for name, value in edits.items():
            monkeypatch.setitem(PAIR, name, value)
        transport = model(READ_REPLY | VERSION_REPLY)
        res = call()
        assert res.status_code == 200
        content = transport.bodies[0]["messages"][0]["content"]
        sent = [_image_bytes(b) for b in content if b["type"] == "image"]
        if call is _read:
            assert sent == [front, back]
            assert res.json()["border"] == identify.border_values(front)
        else:
            assert sent == [identify.model_jpeg(front, 1600), identify.model_jpeg(back, 1600)]
        assert gcs.writes == []

    @pytest.mark.parametrize(
        ("field", "version"),
        # Version 5 exists for the back only, and 2 for the front only.
        [("front_edit_version", 5), ("back_edit_version", 2)],
    )
    def test_a_missing_edit_is_404_though_the_crop_exists(
        self, gcs, model, monkeypatch, call, field, version
    ):
        gcs.seed(BUCKET, f"{PREFIX}images/0003.jpg", FRONT, "image/jpeg")
        gcs.seed(BUCKET, f"{PREFIX}images/0004.jpg", BACK, "image/jpeg")
        monkeypatch.setitem(PAIR, field, version)
        transport = model()
        res = call()
        assert (res.status_code, res.json()["error_code"]) == (404, "OUTPUT_NOT_FOUND")
        assert transport.requests == []

    @pytest.mark.parametrize("field", ["front_edit_version", "back_edit_version"])
    @pytest.mark.parametrize("version", [0, -1, MAX_EDIT_VERSION + 1, "2", 2.0, True, "../0004/5"])
    def test_a_bad_version_is_refused(self, gcs, model, monkeypatch, call, field, version):
        monkeypatch.setitem(PAIR, field, version)
        transport = model()
        res = call()
        assert res.status_code == 422
        assert field in res.text
        assert transport.requests == []


def _framed() -> Image.Image:
    """A different colour along each side."""
    image = Image.new("RGB", (200, 280), (90, 90, 90))
    image.paste((200, 30, 40), (0, 0, 12, 280))
    image.paste((30, 160, 60), (188, 0, 200, 280))
    image.paste((240, 240, 240), (12, 0, 188, 14))
    image.paste((20, 40, 150), (12, 266, 188, 280))
    return image


def _split() -> Image.Image:
    """Strips half one shade and half another, so the medians fall between."""
    image = Image.new("RGB", (400, 560), (0, 0, 0))
    image.paste((255, 255, 255), (0, 280, 400, 560))
    image.paste((10, 10, 10), (200, 0, 400, 560))
    image.paste((13, 13, 13), (200, 281, 400, 560))
    return image


def _gradient() -> Image.Image:
    image = Image.new("RGB", (100, 140))
    image.putdata([(x * 2, y, (x + y) % 256) for y in range(140) for x in range(100)])
    return image


class TestBorderValues:
    # Left, right, top, bottom; L, A, B each. From the calculation the
    # accuracy evaluation used. A change here breaks every stored value.
    GOLDEN = [
        (_framed, [112, 192, 170, 147, 77, 169, 242, 128, 128, 56, 156, 65]),
        (_split, [127.5, 128, 128, 8.5, 128, 128, 3.5, 128, 128, 132.5, 128, 128]),
        (_gradient, [66.5, 109, 121, 128, 186, 101, 51, 170, 127, 141, 125, 97.5]),
    ]

    @pytest.mark.parametrize(("make", "expected"), GOLDEN)
    def test_golden_values(self, make, expected):
        out = io.BytesIO()
        make().save(out, "PNG")
        assert identify.border_values(out.getvalue()) == expected
        res = client.post(
            "/border-values",
            files={"image": ("f.png", out.getvalue(), "image/png")},
            headers=HEADERS,
        )
        assert (res.status_code, res.json()) == (200, {"border": expected})

    @pytest.mark.parametrize(
        ("files", "status_code", "error_code"),
        [
            ({}, 400, "MISSING_IMAGE"),
            ({"image": ("f", b"", "image/jpeg")}, 400, "INVALID_IMAGE"),
            ({"image": ("f", FRONT, "text/plain")}, 415, "UNSUPPORTED_MEDIA_TYPE"),
            ({"image": ("f", b"junk", "image/jpeg")}, 422, "IMAGE_UNDECODABLE"),
        ],
    )
    def test_rejections(self, files, status_code, error_code):
        res = client.post("/border-values", files=files, headers=HEADERS)
        assert (res.status_code, res.json()["error_code"]) == (status_code, error_code)

    def test_auth(self):
        res = client.post("/border-values", files={"image": ("f", FRONT, "image/jpeg")})
        assert res.status_code == 401
