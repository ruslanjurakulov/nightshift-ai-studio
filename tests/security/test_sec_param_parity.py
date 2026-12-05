"""Parameter parity (migration 0272, docs/studio/S9_PARAM_PARITY.md): no request the quote accepts is refused by the worker.

A Studio job that is quoted, held and queued and then refused by the worker before the vendor call is a job that failed after the
person pressed Create. The owner's rule: such a refusal belongs at the quote, with a sentence that names the fix (CLAUDE.md #6). This
test holds the two sides to each other across the WHOLE registry, in a real database:

  * the quote side is the database's own quote_creative_job then create_creative_job, on the real registry rows synced, probed and
    priced the ordinary way (tools/probe_models.py --sync's rows, modules/model_registry.sync_rows);
  * the worker side is RegistryAdapter.submit (modules/creative_adapters.py) up to the vendor call, which is replaced by a sentinel. It
    runs on the params exactly as the database STORED them on the created job (so it sees what create_creative_job filled in, such as
    a default resolution), with local picture, recording and video files, the way the worker hands them over.

What would break without it: a new adapter rule (a `_spec_problems` line) that the registry does not state and the quote does not
read. Before 0272 there were 109 such cases (S9_PARAM_PARITY.md section 3), two of them live failures on minimax-h3.

Every model is covered, hidden ones included: 0227's checkbox can put any of them on sale. Skipped, each for a stated reason: an entry
the database cannot hold (registry_only), one past its shutdown date (no quote sells it, 0125), and ByteDance's (never sold: their
terms_gate, and the owner's standing decision not to expose them).

The gates that are not about params are passed the way a real person passes them, so they hide no case: an adult attestation (0192),
a country our server signed (0208 / 0230), and a rights acknowledgement for the input picture (0174).

Runs in its own scratch database (it commits).
"""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import shutil
import struct
import subprocess
import sys
import time
import uuid
import wave
from pathlib import Path

import psycopg
import pytest

import sec_db

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO))

from modules import creative_adapters as ca  # noqa: E402
from modules import model_registry as mr  # noqa: E402
from modules.capabilities import ADAPTERS, build_adapter  # noqa: E402
from modules.capabilities.base import AdapterError  # noqa: E402
from modules.creative_worker import GenerationRequest  # noqa: E402
from tests.music_check_fakes import with_check  # noqa: E402

#: The adult-attestation terms version the app asks today (test_sec_adult_attestation.TERMS).
ADULT_TERMS = "2026-11-20"
#: A lab-only geo claim key (never a real one), as test_sec_geo_gate_0208 uses.
GEO_KEY = "lab-only-geo-claim-key-0272-not-a-secret-xxxxxxxx"
#: Every capability creative_capability_supported() sells, and what each needs as its input file.
IMAGE_IN = {"edit", "i2v", "upscale", "remove_bg", "describe", "expand", "relight", "erase"}
AUDIO_IN = {"voice_change", "dub", "captions"}
VIDEO_IN = {"video_upscale", "video_edit", "video_reframe", "video_remove_bg"}
TIMED = {"t2v", "i2v", "sfx", "music"}
CLIP = {"t2v", "i2v"}
PICTURE = {"t2i", "edit"}
SHAPED = {"t2i", "t2v", "i2v", "edit", "expand", "video_reframe"}
SHAPES = ("16:9", "9:16", "1:1", "4:3", "3:4", "21:9", "3:2", "2:3", "5:7")
#: What this test cannot exercise, with the reason: a capability ("video_edit") or one model's capability ("model:capability"). The test
#: fails when an entry here turns out to be exercisable (its base case reaches the vendor call), so the list cannot go stale.
_PLACEHOLDER = ("placeholder vendor model: no real call can succeed, so no probe verifies it and no quote sells it (verified_at, "
                "0035); only the lab's stand-in probe puts it on sale here, and its adapter refuses every request by design")
EXEMPT: dict = {
    "generic-video-edit:video_edit": _PLACEHOLDER,
    "generic-video-reframe:video_reframe": _PLACEHOLDER,
    "generic-video-remove-bg:video_remove_bg": _PLACEHOLDER,
    "flux-3-video:t2v": "lists no clip length (durations_s []), so the quote refuses every request (0159): nothing it accepts can fail",
}


def _exempt(model, cap):
    return EXEMPT.get(f"{model}:{cap}") or EXEMPT.get(cap)
#: The source file a media tool is measured at (seconds): inside every model's limits.max_source_seconds.
SOURCE_SECONDS = 5


def _skip_reason(e) -> str | None:
    if e.registry_only:
        return "registry_only: the database cannot hold its capability, so no quote sells it"
    if e.shut_down():
        return "shut_down: past its announced shutdown date, so no quote sells it (0125)"
    if mr.is_bytedance(e.raw):
        return "ByteDance: never sold here (terms_gate and the owner's decision); 0272 does not change that"
    return None


def pairs():
    out = []
    for e in sorted(mr.registry().values(), key=lambda x: x.id):
        if _skip_reason(e):
            continue
        out.extend((e, cap) for cap in e.capabilities)
    return out


# ── G1 (image_size dropped on the way to the adapter): fixed by PR #999, not by 0272 ──────────────────────────────────────────────

def _g1_fixed() -> bool:
    """Whether the worker passes the job's image_size to the adapter (PR #999). Asked of the code itself, so the xfail below ends the
    day #999 is in the base: strict, it then fails until the mark comes off."""
    req = GenerationRequest(job_id="j", org_id="o", capability="t2i", model="m", params={"prompt": "x", "image_size": "1K"})
    return getattr(ca.capability_request(req), "image_size", None) == "1K"


def _is_g1(e, cap) -> bool:
    return cap in PICTURE and e.variants_by == "image_size"


# ── the lab ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

def _claims(role, uid=None):
    return json.dumps({"role": role, **({"sub": uid} if uid else {})})


def _geo(uid):
    body = f"v1.UZ.{uid}.{int(time.time() + 120)}"
    return json.dumps({"x-nightshift-geo": body + "." + hmac.new(GEO_KEY.encode(), body.encode(), hashlib.sha256).hexdigest()})


class Lab:
    """One connection, one transaction per call: thousands of cases, so no connection per statement."""

    def __init__(self, dsn):
        self.dsn = dsn
        self.c = psycopg.connect(dsn, autocommit=True)
        self.org = str(uuid.uuid4())
        self.uid = str(uuid.uuid4())
        self.keys = 0

    def su(self, q, p=None):
        cur = self.c.execute(q, p)
        return cur.fetchall() if cur.description else None

    def act(self, q, p=None):
        """As the org's owner through PostgREST, with a country our server signed (the gate is not what is measured)."""
        with self.c.transaction():
            self.c.execute("select set_config('request.jwt.claims', %s, true)", [_claims("authenticated", self.uid)])
            self.c.execute("select set_config('request.headers', %s, true)", [_geo(self.uid)])
            self.c.execute("set local role authenticated")
            cur = self.c.execute(q, p)
            return cur.fetchall() if cur.description else None

    def refused(self, fn):
        try:
            fn()
        except psycopg.Error as e:
            return [e.sqlstate, str(e).splitlines()[0], (e.diag.message_detail or "")[:300]]
        return None

    def asset(self, kind, mime, duration=None):
        return str(self.su(
            "select public.register_asset(gen_random_uuid(), %s, %s, %s, 1000, %s, 'generated', "
            "p_width => 1280, p_height => 720, p_duration_s => %s::numeric) ->> 'id'",
            [self.org, kind, mime, uuid.uuid4().hex * 2, duration])[0][0])


def _sell(lab, entries):
    """The real rows, sold the ordinary way: synced, probed per capability, beta, a price for the base unit and every variant. The plan
    and terms gates are opened, as test_sec_creative_prompt_limits does: the measurement is of the params, not of who may buy."""
    rows = mr.sync_rows(entries)
    for r in rows:
        r["entitlement"] = "any"
        r["spec"]["terms_gate"] = None
    lab.su("select public.sync_model_registry(%s::jsonb)", [json.dumps(rows)])
    for r in rows:
        for cap in r["capabilities"]:
            lab.su("select public.record_model_probe(%s, %s, %s, %s, true, null, null, 10, 100, 'security-lab')",
                   [r["id"], r["adapter"], r["spec"]["vendor_model"], cap])
        lab.su("update public.model_registry set availability = 'beta' where id = %s", [r["id"]])
        variants = (r["spec"]["pricing"].get("variants") or {}).get("prices") or {}
        for unit in [r["credit_unit"], *(mr.credit_unit_for(r["id"], r["spec"]["pricing"]["unit"], k) for k in variants)]:
            lab.su("insert into public.credit_prices (unit, credits_per_unit, margin) values (%s, 2, 0) on conflict (unit) do nothing",
                   [unit])
    return {r["id"] for r in rows}


# ── local files the worker hands over ───────────────────────────────────────────────────────────────────────────────────────────

def _files(tmp: Path) -> dict:
    from PIL import Image

    png = tmp / "first.png"
    Image.new("RGB", (1280, 720), (90, 120, 150)).save(png)
    end = tmp / "last.png"
    Image.new("RGB", (1280, 720), (150, 120, 90)).save(end)
    wav = tmp / "speech.wav"
    with wave.open(str(wav), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(16000)
        w.writeframes(struct.pack("<h", 0) * 16000 * SOURCE_SECONDS)
    mp4 = tmp / "clip.mp4"
    # A real 5 s H.264 clip where ffmpeg is installed: the video tools read the file's codec and frame rate before they send it
    # (read_frames). Where it is not (the lab's CI job installs none), a stand-in header, and a video tool's refusal of it is a rule
    # about the file's contents, which no quote can see: recorded as file_dependent, never as a param offender.
    real = False
    if shutil.which("ffmpeg") and shutil.which("ffprobe"):
        done = subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", f"testsrc=size=320x240:rate=24:duration={SOURCE_SECONDS}",
                               "-c:v", "libx264", "-pix_fmt", "yuv420p", str(mp4)], capture_output=True, timeout=120)
        real = done.returncode == 0 and mp4.is_file()
    if not real:
        mp4.write_bytes(b"\x00\x00\x00\x18ftypmp42" + b"\x00" * 1024)
    return {"image": png, "end": end, "audio": wav, "video": mp4, "video_real": real}


# ── the grid ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

def _base(e, cap) -> dict:
    """A request this model should take for this capability, from its own registry lists (the probe's where it states one)."""
    probe = e.raw["probe"] if e.raw["probe"]["capability"] == cap else {}
    p: dict = {}
    if cap not in ("upscale", "remove_bg", "voice_change", "dub", "captions", "describe", "video_upscale", "expand",
                   "video_reframe", "video_remove_bg"):
        p["prompt"] = {"erase": "the lamp", "relight": "soft morning light", "video_edit": "make it snow",
                       "tts": "Hello from the lab."}.get(cap, "a lighthouse at dawn, slow push in")
    if cap == "relight":
        p.pop("prompt")
        p["look"] = e.relight_looks[0] if e.relight_looks else "soft"
    if cap in TIMED and e.durations_s:
        p["duration_s"] = probe.get("duration_s") if probe.get("duration_s") in e.durations_for(cap) else e.durations_for(cap)[0]
    # The resolution the job runs at when it names none: the database stores it on the job (0070). A model that pins none is sent none.
    if cap in CLIP and e.default_resolution:
        p["resolution"] = e.default_resolution
    if cap in CLIP and e.priced_by_audio:
        p["audio"] = False
    if cap in PICTURE and e.qualities:
        p["quality"] = e.qualities[0]
    if cap in PICTURE and e.variants_by == "image_size" and e.image_sizes:
        p["image_size"] = e.image_sizes[0]
    if cap == "upscale":
        p["factor"] = e.upscale_factors[0] if e.upscale_factors else 2
    if cap == "video_upscale":
        p["target_resolution"] = e.upscale_targets[0] if e.upscale_targets else "1k"
    if cap in ("expand", "video_reframe"):
        p["aspect_ratio"] = e.aspects_for(cap)[0] if e.aspects_for(cap) else "16:9"
    if cap == "voice_change":
        p["voice_id"] = "A" * 20
    if cap == "tts":
        p["voice_id"] = "B" * 20  # the shape of a voice from the account's list (20 letters and digits)
    if cap == "dub":
        p["target_language"] = next((x for x in e.languages if x in ("uz", "ru", "en")), "en")
    if cap == "i2v" and e.end_frame_required:
        p["end_asset_id"] = "END"
    return p


def grid(e, cap):
    base = _base(e, cap)
    yield "base", dict(base)

    def without(k):
        return {x: v for x, v in base.items() if x != k}

    if "prompt" in base:
        yield "no_prompt", without("prompt")
        # Blank by the adapters' own test: white space and zero-width characters only (minimax.py strips both).
        yield "blank_prompt", {**base, "prompt": " ​⁠ "}
        # White space only, no zero-width character: str.strip() removes it all, btrim() none of it (BR-0272-01).
        yield "white_space_prompt", {**base, "prompt": "\u3000\t\u00a0"}
        yield "negative_prompt", {**base, "negative_prompt": "blur"}
        yield f"prompt_at_limit={e.max_prompt_chars}", {**base, "prompt": "a" * e.max_prompt_chars}
        yield "long_prompt_2500", {**base, "prompt": "a" * 2500}
    if cap in SHAPED:
        listed = set(e.aspect_ratios) | {a for v in e.aspect_ratios_by_capability.values() for a in v}
        for s in sorted(set(SHAPES) | listed):
            yield f"aspect={s}", {**base, "aspect_ratio": s}
        if "aspect_ratio" in base:
            yield "no_aspect", without("aspect_ratio")
    if cap in TIMED:
        listed = set(e.durations_s)
        for d in sorted(listed | {1, 4, 5, 6, 8, 10, 12, 20} | {max(listed or {0}) + 1}):
            yield f"duration={d}", {**base, "duration_s": d}
        if "duration_s" in base:
            yield "no_duration", without("duration_s")
    if cap in CLIP:
        for r in sorted(set(e.resolutions) | {"480p", "540p", "720p", "768p", "1080p", "1440p", "2k", "4k"}):
            yield f"resolution={r}", {**base, "resolution": r}
        if "resolution" in base:
            yield "no_resolution", without("resolution")
        # Cross-field rules (G7: some lengths only at some resolutions): every listed resolution with every listed length.
        if len(e.resolutions) > 1 and len(e.durations_s) > 1:
            for r in e.resolutions:
                for d in e.durations_s:
                    yield f"resolution={r}+duration={d}", {**base, "resolution": r, "duration_s": d}
        yield "audio=true", {**base, "audio": True}
        yield "audio=false", {**base, "audio": False}
    if cap == "i2v":
        yield "end_frame", {**base, "end_asset_id": "END"}
        if "end_asset_id" in base:
            yield "no_end_frame", without("end_asset_id")
    if cap in PICTURE:
        for q in sorted(set(e.qualities) | {"low", "medium", "high"}):
            yield f"quality={q}", {**base, "quality": q}
        if "quality" in base:
            yield "no_quality", without("quality")
        for s in sorted(set(e.image_sizes) | {"512", "1K", "2K", "4K"}):
            yield f"image_size={s}", {**base, "image_size": s}
        if "image_size" in base:
            yield "no_image_size", without("image_size")
    if cap == "upscale":
        for f in (2, 4):
            yield f"factor={f}", {**base, "factor": f}
    if cap == "video_upscale":
        for t in sorted(set(e.upscale_targets) | {"720p", "1k", "2k", "4k"}):
            yield f"target={t}", {**base, "target_resolution": t}
    if cap == "dub":
        for lang in ("uz", "ru", "en"):
            yield f"target_language={lang}", {**base, "target_language": lang}
    if cap in ("captions", "describe"):
        for lang in ("en", "ru", "uz"):
            yield f"language={lang}", {**base, "language": lang}
    if cap == "relight":
        for look in ("soft", "warm", "cool", "golden_hour", "dramatic", "studio"):
            yield f"look={look}", {**base, "look": look}
        yield "words_instead_of_look", {"prompt": "soft morning light"}
    if cap == "tts":
        yield "no_voice", without("voice_id")
        yield "voice=short", {**base, "voice_id": "rachel"}


# ── the two sides ───────────────────────────────────────────────────────────────────────────────────────────────────────────────

class _Sent(Exception):
    """The worker reached its HTTP transport: every check before the first vendor call passed, the adapter's own submit included."""


class _Transport:
    """Every adapter reaches a vendor through its session (HttpAdapter._call, the Luma / Pika uploads, SafeResultMixin): stubbed here,
    so the refusals an adapter's submit makes before its first call are measured too, and nothing leaves the lab."""

    def request(self, *_a, **_k):
        raise _Sent()

    get = post = put = request


#: A stand-in key for every adapter (never a real one): a worker without a key refuses before it sends anything (not_configured),
#: which would hide every later check.
LAB_ENV = {k: "lab-key-0272-not-a-secret" for cls in ADAPTERS.values() for k in getattr(cls, "key_env", ())}


def worker_verdict(e, cap, stored, quantity, files):
    adapter = build_adapter(e.adapter, env=LAB_ENV, session=_Transport())
    # The parity harness models a configured worker: a production worker that sells Lyria always has its music check (#1000),
    # so the Lyria adapter gets a passing stand-in here, as tests/music_check_fakes.with_check gives the worker suites.
    if hasattr(adapter, "music_check"):
        with_check(adapter)
    src = ()
    if cap in IMAGE_IN:
        src = (files["image"],)
    elif cap in AUDIO_IN:
        src = (files["audio"],)
    elif cap in VIDEO_IN:
        src = (files["video"],)
    req = GenerationRequest(job_id=str(uuid.uuid4()), org_id="o", capability=cap, model=e.id, params=stored,
                            input_files=src, end_file=files["end"] if stored.get("end_asset_id") else None,
                            quantity=quantity, source_size=(1280, 720) if cap in IMAGE_IN else None,
                            source_duration_s=float(SOURCE_SECONDS) if cap in AUDIO_IN | VIDEO_IN else None)
    try:
        ca.RegistryAdapter(e, adapter, sync_store={}).submit(req)
    except _Sent:
        return None
    except ca.CreativeAdapterError as x:
        return [x.code, x.message[:300]]
    except AdapterError as x:  # the adapter's own submit refused before its first call: the job fails with this code
        return [x.code, str(x)[:300]]
    except Exception as x:  # noqa: BLE001 — recorded, and test_every_case_reaches_the_transport_or_is_refused fails on it
        return ["error:" + type(x).__name__, str(x)[:300]]
    return ["error:no_call", "submit returned without reaching the transport"]


@pytest.fixture(scope="module")
def lab():
    admin = sec_db.admin_dsn()
    if not admin:
        if os.environ.get("NIGHTSHIFT_SECURITY_REQUIRED"):
            pytest.fail(f"{sec_db.DSN_ENV} is not set", pytrace=False)
        pytest.skip(f"{sec_db.DSN_ENV} is not set — the security lab needs a scratch Postgres")
    name = f"ns_parity_{uuid.uuid4().hex[:8]}"
    one = Lab(sec_db.build(admin, name))
    # 0273 (the vendor balance guard) sits on 0272's creative_price, last in the chain; this module measures and replays 0272 on its
    # own bases, so the guard's hunk comes off first (its rollback gives 0272's body back byte for byte).
    sec_db.take_off_0273(one.c)
    try:
        yield one
    finally:
        one.c.close()
        if not os.environ.get("NIGHTSHIFT_SECURITY_KEEP"):
            sec_db.drop_database(admin, name)


@pytest.fixture(scope="module")
def measured(lab, tmp_path_factory):
    return _measure(lab, tmp_path_factory.mktemp("parity"))


def _measure(lab, tmp):
    lab.su("insert into auth.users (id, email) values (%s, 'parity@lab.io')", [lab.uid])
    lab.su("insert into public.organizations (id, name, slug) values (%s, 'Parity', 'org-parity-0272')", [lab.org])
    lab.su("insert into public.org_members (org_id, user_id, email, role) values (%s, %s, 'parity@lab.io', 'owner')", [lab.org, lab.uid])
    lab.su("select public.grant_credits(%s, 10000000, 'test')", [lab.org])
    lab.su("insert into public.credit_prices (unit, credits_per_unit, margin) values ('job_minimum', 1, 0) "
           "on conflict (unit) do update set credits_per_unit = 1")
    lab.su("select vault.create_secret(%s, 'nightshift_geo_claim_key', 'lab')", [GEO_KEY])
    # A model with a blocked list and no allow-list cannot be on sale (0142 / 0238): the CHECK is dropped in this throwaway database
    # only, as test_sec_geo_gate_0208 does, so its params are measured too (grounded-image-1.0 is such a model today).
    lab.su("alter table public.model_registry drop constraint if exists model_registry_countries_before_sale")
    lab.act("select public.record_adult_attestation(true, %s, 'email_signup')", [ADULT_TERMS])
    entries = sorted({e.id: e for e, _ in pairs()}.values(), key=lambda x: x.id)
    sold = _sell(lab, entries)
    files = _files(tmp)
    assets = {"image": lab.asset("image", "image/png"), "end": lab.asset("image", "image/png"),
              "audio": lab.asset("audio", "audio/wav", SOURCE_SECONDS), "video": lab.asset("video", "video/mp4", SOURCE_SECONDS)}
    # 0174: a model that needs a rights acknowledgement for an input (Runway: likeness_photo) gets it, for every input, at the version
    # the database asks for today.
    for kind, version in lab.su("select kind, text_version from public.rights_acknowledgement_kinds"):
        for a in assets.values():
            lab.act("select public.acknowledge_rights(%s, %s, %s, 'en')", [kind, version, a])
    results = []
    for e, cap in pairs():
        for case, params in grid(e, cap):
            results.append(_one(lab, e, cap, case, params, assets, files, sold))
    if os.environ.get("PARITY_OUT"):  # one JSON line per case, for reading a failure in full
        Path(os.environ["PARITY_OUT"]).write_text("".join(json.dumps(r) + "\n" for r in results), encoding="utf-8")
    return results


def _one(lab, e, cap, case, params, assets, files, sold):
    q = dict(params)
    if cap in IMAGE_IN:
        q["source_asset_id"] = assets["image"]
    elif cap in AUDIO_IN:
        q["source_asset_id"] = assets["audio"]
    elif cap in VIDEO_IN:
        q["source_asset_id"] = assets["video"]
    if q.get("end_asset_id"):
        q["end_asset_id"] = assets["end"]
    row = {"model": e.id, "cap": cap, "case": case, "quote": None, "worker": None, "sold": e.id in sold}
    row["quote"] = lab.refused(lambda: lab.act("select public.quote_creative_job(%s::uuid, %s, %s, %s::jsonb)",
                                               [lab.org, cap, e.id, json.dumps(q)]))
    stored, quantity = q, None
    if row["quote"] is None:
        lab.keys += 1
        made = lab.refused(lambda: lab.act(
            "select public.create_creative_job(%s::uuid, %s, %s, %s::jsonb, 'exact', %s, 10000000::numeric)",
            [lab.org, cap, e.id, json.dumps(q), f"parity-{lab.keys}"]))
        if made is not None:
            row["quote"] = made + ["create_refused"]
        else:
            stored, quantity = lab.su("select params, quantity from public.creative_jobs where org_id = %s "
                                      "order by created_at desc limit 1", [lab.org])[0]
            quantity = float(quantity) if quantity is not None else None
        # The plan's one parallel run: end the job and release its hold before the next create.
        lab.su("update public.creative_jobs set status = 'cancelled', finished_at = now() "
               "where org_id = %s and status not in ('succeeded', 'failed', 'cancelled')", [lab.org])
        lab.su("update public.credit_reservations set status = 'released' where org_id = %s and status = 'open'", [lab.org])
    row["worker"] = worker_verdict(e, cap, stored, quantity, files)
    row["file_dependent"] = bool(cap in VIDEO_IN and not files["video_real"] and row["worker"])
    return row


def _table(rows) -> str:
    return "\n".join(f"  {r['model']:<32} {r['cap']:<14} {r['case']:<30} {(r['worker'] or ['', ''])[1][:150]}" for r in rows)


# ── the assertions ──────────────────────────────────────────────────────────────────────────────────────────────────────────────

def test_every_registry_model_that_is_not_skipped_was_put_on_sale_in_the_lab(measured):
    unsold = sorted({r["model"] for r in measured if not r["sold"]})
    assert not unsold, f"the sync did not take these rows, so nothing of theirs was measured: {unsold}"


def test_every_model_and_capability_has_a_base_request_that_reaches_the_vendor_call(measured):
    """Without this, a pair the quote refuses outright is measured as "agrees" in every case: the grid would prove nothing about it.
    A capability in EXEMPT is allowed not to reach it, and is NOT allowed to reach it (then it is exercisable: take it out)."""
    base = {(r["model"], r["cap"]): r for r in measured if r["case"] == "base"}
    dead, stale = [], []
    for (m, cap), r in sorted(base.items()):
        reached = r["quote"] is None and (r["worker"] is None or r["file_dependent"])
        if _is_g1(mr.get(m), cap) and not _g1_fixed():
            reached = r["quote"] is None   # G1: the worker refuses every such job until #999 (see the xfail below)
        # Only a conclusive pass proves an exempt pair exercisable. A refusal of the stand-in file (file_dependent: no ffmpeg on
        # CI's security job, so the lab video is not a real clip) says nothing either way; counting it as "reached" made the three
        # generic-video placeholders look stale on CI only.
        if _exempt(m, cap) and r["quote"] is None and r["worker"] is None:
            stale.append(f"{m}/{cap}")
        elif not _exempt(m, cap) and not reached:
            dead.append(f"{m}/{cap}: quote {r['quote']} worker {r['worker']}")
    assert not stale, f"EXEMPT names a capability that is exercised: {stale}"
    assert not dead, "these pairs never reach the vendor call with their base request:\n" + "\n".join(dead)


def test_every_case_reaches_the_transport_or_is_refused(measured):
    """The worker side is real: every case the quote accepts either reached the stubbed transport or was refused by the worker's own
    words (CreativeAdapterError). Anything else (a missing key, a crash, a submit that sent nothing) would read as "agrees"."""
    odd = [r for r in measured if r["quote"] is None and r["worker"] is not None and r["worker"][0].startswith("error:")]
    assert not odd, _table(odd)


def test_every_sold_capability_is_covered(lab, measured):
    # What the database sells (creative_capability_supported), not a list typed here; what the registry lists, not skipped.
    schema = json.loads((REPO / "schemas" / "model_registry.schema.json").read_text(encoding="utf-8"))
    every = schema["$defs"]["capability"]["enum"]
    sold = {c for c in every if lab.su("select public.creative_capability_supported(%s)", [c])[0][0]}
    listed = {cap for e in mr.registry().values() if not _skip_reason(e) for cap in e.capabilities}
    covered = {r["cap"] for r in measured}
    assert sold & listed <= covered, (sold & listed) - covered


def test_no_request_the_quote_accepts_is_refused_by_the_worker(measured):
    bad = [r for r in measured if r["quote"] is None and r["worker"] is not None and not _is_g1(mr.get(r["model"]), r["cap"])
           and not _exempt(r["model"], r["cap"]) and not r["file_dependent"]]
    total = len(measured)
    agree = sum(1 for r in measured if (r["quote"] is None) == (r["worker"] is None))
    assert not bad, (f"{len(bad)} of {total} cases are accepted by the quote and refused by the worker ({agree} agree):\n"
                     + _table(bad))


@pytest.mark.xfail(not _g1_fixed(), strict=True, reason="PR #999: capability_request does not pass image_size to the adapter yet")
def test_g1_a_model_sold_by_picture_size_gets_its_size(measured):
    bad = [r for r in measured if r["quote"] is None and r["worker"] is not None and _is_g1(mr.get(r["model"]), r["cap"])]
    assert not bad, f"{len(bad)} G1 cases:\n" + _table(bad)


# ── the file itself ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

#: 0248's fold (comments stripped, then white space folded): what 0272's guard and end state read, and what Atlas checks live. Then raw.
FOLD = ("select md5(regexp_replace(regexp_replace(prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), '[[:space:]]+', ' ', 'g')), "
        "md5(prosrc) from pg_proc where oid = %s::regprocedure")
CP, FP = "public.creative_price(uuid, text, text, jsonb)", "public.film_price(public.films)"
BEFORE_CP_A = ("1a684c0853ea1851223265336c09cc85", "aee9d80290ab44eeda846912307c6c0b")  # 0228's body (live on 2026-12-04)
BEFORE_CP_B = ("41f905d22c0af2b950ad856f8d8d4a7e", "f26188fd4071cc9a8991a1160a505706")  # 0265 on 0228 (main's chain)
BEFORE_FP = ("a790409533c05c7f2f33141d9e94982c", "7ea1a432cd48729599e76cc54d72ede9")    # 0269's film_price (on 0264's)
AFTER = {"cp_a": "14dc7b4af8b57e8f7966c41bab81bcab", "cp_b": "8ee9d2a9e5bbaf3a38f80a887fbb5a87", "fp": "19ced4701e60e13d3bd0b259d1958e3a"}


def _md5(lab, sig):
    return tuple(lab.su(FOLD, [sig])[0])


def test_the_file_replays_refuses_drift_and_rolls_back_to_the_exact_base(lab):
    migration, rollback = sec_db.MIGRATION_0272.read_text(encoding="utf-8"), sec_db.ROLLBACK_0272.read_text(encoding="utf-8")
    assert (_md5(lab, CP)[0], _md5(lab, FP)[0]) == (AFTER["cp_b"], AFTER["fp"]), "the lab builds every migration: 0272 on 0265 on 0228 (base B)"
    lab.su(migration)
    assert (_md5(lab, CP)[0], _md5(lab, FP)[0]) == (AFTER["cp_b"], AFTER["fp"]), "a replay changes nothing"
    lab.su(rollback)
    assert (_md5(lab, CP), _md5(lab, FP)) == (BEFORE_CP_B, BEFORE_FP), "the rollback puts both bodies back byte for byte"
    lab.su(rollback)
    assert (_md5(lab, CP), _md5(lab, FP)) == (BEFORE_CP_B, BEFORE_FP), "a second rollback changes nothing (a notice)"
    # Drift: a creative_price that is neither base is refused by name, and nothing is changed.
    with pytest.raises(psycopg.Error, match="0272 found a creative_price"):
        with lab.c.transaction(force_rollback=True):
            body = lab.su("select pg_get_functiondef(%s::regprocedure)", [CP])[0][0]
            lab.su(body.replace("  if cap !~ ", "  perform 1;" + chr(10) + "  if cap !~ ", 1))
            lab.su(sec_db.migration_0272_body())
    assert (_md5(lab, CP), _md5(lab, FP)) == (BEFORE_CP_B, BEFORE_FP)
    lab.su(migration)
    assert (_md5(lab, CP)[0], _md5(lab, FP)[0]) == (AFTER["cp_b"], AFTER["fp"])
    assert lab.su("select not has_function_privilege('authenticated', %s, 'EXECUTE') and not has_function_privilege('authenticated', %s, "
                  "'EXECUTE')", [CP, FP])[0][0]


@pytest.mark.parametrize("sig", [CP, FP])
def test_0272_refuses_a_creative_price_not_owned_by_postgres(lab, sig):
    """BR-0243-02: a body re-created by another role is drift, whatever its text. Both of 0272's functions are checked."""
    with pytest.raises(psycopg.Error, match="owned by lab_not_postgres_0272"):
        with lab.c.transaction(force_rollback=True):
            lab.su("create role lab_not_postgres_0272")
            lab.su(f"alter function {sig} owner to lab_not_postgres_0272")
            lab.su(sec_db.migration_0272_body())
    assert lab.su("select pg_get_userbyid(proowner) from pg_proc where oid = %s::regprocedure", [sig])[0][0] == "postgres"


@pytest.mark.parametrize("sig", [CP, FP])
def test_rollback_0272_refuses_a_creative_price_not_owned_by_postgres(lab, sig):
    with pytest.raises(psycopg.Error, match="owned by lab_not_postgres_0272"):
        with lab.c.transaction(force_rollback=True):
            lab.su("create role lab_not_postgres_0272")
            lab.su(f"alter function {sig} owner to lab_not_postgres_0272")
            lab.su(sec_db.rollback_0272_body())
    assert (_md5(lab, CP)[0], _md5(lab, FP)[0]) == (AFTER["cp_b"], AFTER["fp"]), "nothing taken out"


def test_0272_a_failed_end_state_leaves_creative_price_unpatched(lab):
    """The file is one transaction (begin / commit): when its end state fails, the hunks it already put in are undone with it."""
    lab.su(sec_db.ROLLBACK_0272.read_text(encoding="utf-8"))
    try:
        text = sec_db.MIGRATION_0272.read_text(encoding="utf-8")
        tampered = text.replace(f"if h is distinct from '{AFTER['fp']}' or who", "if h is distinct from 'lab-not-an-md5' or who", 1)
        assert tampered != text
        with pytest.raises(sec_db.ApplyError, match="0272 end state: film_price"):
            sec_db.apply_files(lab.dsn, [_Text(tampered)])
        assert (_md5(lab, CP), _md5(lab, FP)) == (BEFORE_CP_B, BEFORE_FP), "neither hunk is left behind"
    finally:
        lab.su(sec_db.MIGRATION_0272.read_text(encoding="utf-8"))
    assert _md5(lab, CP)[0] == AFTER["cp_b"]


class _Text:
    """A migration's text where apply_files expects a file."""

    def __init__(self, text):
        self.text = text

    def read_text(self, encoding="utf-8"):
        return self.text

    def relative_to(self, _other):
        return "0272 (tampered)"


def test_0272_applies_on_base_b_and_rollback_restores_it(lab):
    """Base B is main's chain: 0265 (operator preview priced by picture size) on 0228. 0272 applies on it, a replay changes nothing,
    and the rollback restores it byte for byte (raw md5 too)."""
    with lab.c.transaction(force_rollback=True):
        lab.su(sec_db.rollback_0272_body())
        assert _md5(lab, CP) == BEFORE_CP_B and sec_db.has_0265(lab.c)
        lab.su(sec_db.migration_0272_body())
        assert (_md5(lab, CP)[0], _md5(lab, FP)[0]) == (AFTER["cp_b"], AFTER["fp"])
        lab.su(sec_db.migration_0272_body())
        assert _md5(lab, CP)[0] == AFTER["cp_b"], "a replay changes nothing"
        lab.su(sec_db.rollback_0272_body())
        assert (_md5(lab, CP), _md5(lab, FP)) == (BEFORE_CP_B, BEFORE_FP)
    assert _md5(lab, CP)[0] == AFTER["cp_b"]


def test_0272_applies_on_base_a_without_0265_and_rollback_restores_it(lab):
    """Base A is 0228's creative_price alone (0265 taken off with its own rollback): 0272 applies on it too, and its rollback
    restores it byte for byte."""
    with lab.c.transaction(force_rollback=True):
        lab.su(sec_db.rollback_0265_body())          # 0272's rollback first, then 0265's
        assert _md5(lab, CP) == BEFORE_CP_A and not sec_db.has_0265(lab.c)
        lab.su(sec_db.migration_0272_body())
        assert (_md5(lab, CP)[0], _md5(lab, FP)[0]) == (AFTER["cp_a"], AFTER["fp"])
        lab.su(sec_db.migration_0272_body())
        assert _md5(lab, CP)[0] == AFTER["cp_a"], "a replay changes nothing"
        lab.su(sec_db.rollback_0272_body())
        assert (_md5(lab, CP), _md5(lab, FP)) == (BEFORE_CP_A, BEFORE_FP)
        lab.su(sec_db.rollback_0272_body())
        assert _md5(lab, CP) == BEFORE_CP_A, "a second rollback changes nothing (a notice)"
    assert _md5(lab, CP)[0] == AFTER["cp_b"]


@pytest.mark.parametrize("field,value", [
    ("{inputs,prompt_required}", '"i2v"'), ("{aspect_ratios_by_capability}", '["i2v"]'),
    ("{aspect_ratios_by_capability,i2v}", '"none"'), ("{inputs,end_frame_required}", '"yes"'),
    ("{inputs,voice_required}", '{"tts": true}'), ("{limits,durations_s_by_capability}", '[5]'),
    ("{limits,durations_s_by_resolution}", '{"768p": 6}'),
])
def test_a_wrongly_typed_rule_field_refuses_rather_than_disables(lab, measured, field, value):
    """A rule field present with the wrong type is a malformed row: the quote refuses it (model_not_sellable, by name) and never
    reads it as "no rule", which would sell what the worker refuses. The worker raises on it too (tests/test_param_parity_registry)."""
    with lab.c.transaction(force_rollback=True):
        lab.su("update public.model_registry set spec = jsonb_set(spec, %s::text[], %s::jsonb, true) where id = 'minimax-h3'",
               [field, value])
        got = lab.refused(lambda: lab.act("select public.quote_creative_job(%s::uuid, 'i2v', 'minimax-h3', %s::jsonb)", [
            lab.org, json.dumps({"source_asset_id": lab.su("select id::text from public.media_assets where org_id = %s and kind = 'image' "
                                                            "limit 1", [lab.org])[0][0], "duration_s": 6, "resolution": "768p"})]))
        assert got is not None and got[1] == "model_not_sellable" and "registry row is malformed" in got[2], got
