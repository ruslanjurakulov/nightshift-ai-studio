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
import struct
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
from modules.capabilities import build_adapter  # noqa: E402
from modules.creative_worker import GenerationRequest  # noqa: E402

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
    mp4.write_bytes(b"\x00\x00\x00\x18ftypmp42" + b"\x00" * 1024)
    return {"image": png, "end": end, "audio": wav, "video": mp4}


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
    """The vendor call was reached: every pre-submit check passed."""


def worker_verdict(e, cap, stored, quantity, files):
    adapter = build_adapter(e.adapter, env={})

    def sent(*_a, **_k):
        raise _Sent()

    adapter.submit = sent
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
    except Exception as x:  # noqa: BLE001 — any refusal before the vendor call is a refusal, whatever its type
        return [type(x).__name__, str(x)[:300]]
    return None


@pytest.fixture(scope="module")
def lab():
    admin = sec_db.admin_dsn()
    if not admin:
        if os.environ.get("NIGHTSHIFT_SECURITY_REQUIRED"):
            pytest.fail(f"{sec_db.DSN_ENV} is not set", pytrace=False)
        pytest.skip(f"{sec_db.DSN_ENV} is not set — the security lab needs a scratch Postgres")
    name = f"ns_parity_{uuid.uuid4().hex[:8]}"
    one = Lab(sec_db.build(admin, name))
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
        reached = r["quote"] is None and r["worker"] is None
        if _is_g1(mr.get(m), cap) and not _g1_fixed():
            reached = r["quote"] is None   # G1: the worker refuses every such job until #999 (see the xfail below)
        if _exempt(m, cap) and reached:
            stale.append(f"{m}/{cap}")
        elif not _exempt(m, cap) and not reached:
            dead.append(f"{m}/{cap}: quote {r['quote']} worker {r['worker']}")
    assert not stale, f"EXEMPT names a capability that is exercised: {stale}"
    assert not dead, "these pairs never reach the vendor call with their base request:\n" + "\n".join(dead)


def test_every_sold_capability_is_covered(measured):
    sold = {"t2i", "t2v", "tts", "sfx", "music", "edit", "i2v", "upscale", "remove_bg", "voice_change", "dub", "video_upscale",
            "describe", "captions", "expand", "relight", "erase", "video_edit", "video_reframe", "video_remove_bg"}
    covered = {r["cap"] for r in measured}
    # A capability no registry model lists yet has nothing to measure; one the quote sells and some model lists must be measured.
    listed = {cap for e in mr.registry().values() if not _skip_reason(e) for cap in e.capabilities}
    assert (sold & listed) - set(EXEMPT) <= covered, (sold & listed) - covered


def test_no_request_the_quote_accepts_is_refused_by_the_worker(measured):
    bad = [r for r in measured if r["quote"] is None and r["worker"] is not None and not _is_g1(mr.get(r["model"]), r["cap"])
           and not _exempt(r["model"], r["cap"])]
    total = len(measured)
    agree = sum(1 for r in measured if (r["quote"] is None) == (r["worker"] is None))
    assert not bad, (f"{len(bad)} of {total} cases are accepted by the quote and refused by the worker ({agree} agree):\n"
                     + _table(bad))


@pytest.mark.xfail(not _g1_fixed(), strict=True, reason="PR #999: capability_request does not pass image_size to the adapter yet")
def test_g1_a_model_sold_by_picture_size_gets_its_size(measured):
    bad = [r for r in measured if r["quote"] is None and r["worker"] is not None and _is_g1(mr.get(r["model"]), r["cap"])]
    assert not bad, f"{len(bad)} G1 cases:\n" + _table(bad)


# ── the file itself ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

#: 0248's fold (comments stripped, then white space folded): what 0272's guard and end state read, and what Atlas checks live.
FOLD = ("select md5(regexp_replace(regexp_replace(prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), '[[:space:]]+', ' ', 'g')), "
        "md5(prosrc) from pg_proc where oid = 'public.creative_price(uuid, text, text, jsonb)'::regprocedure")
BEFORE_0228 = ("1a684c0853ea1851223265336c09cc85", "aee9d80290ab44eeda846912307c6c0b")  # folded, raw: main's live body
AFTER_0228 = "8d91114006869da1186185dff517dd4f"


def test_the_file_replays_refuses_drift_and_rolls_back_to_the_exact_base(lab):
    migration = sec_db.MIGRATION_0272.read_text(encoding="utf-8")
    rollback = sec_db.ROLLBACK_0272.read_text(encoding="utf-8")
    assert lab.su(FOLD)[0][0] == AFTER_0228, "the lab builds every migration: 0272 on 0228's creative_price"
    lab.su(migration)
    assert lab.su(FOLD)[0][0] == AFTER_0228, "a replay changes nothing"
    lab.su(rollback)
    assert tuple(lab.su(FOLD)[0]) == BEFORE_0228, "the rollback puts 0228's body back byte for byte"
    lab.su(rollback)
    assert tuple(lab.su(FOLD)[0]) == BEFORE_0228, "a second rollback changes nothing (a notice)"
    # Drift: a creative_price that is neither base is refused by name, and nothing is changed.
    with pytest.raises(psycopg.Error, match="0272 found a creative_price"):
        with lab.c.transaction():
            body = lab.su("select pg_get_functiondef('public.creative_price(uuid, text, text, jsonb)'::regprocedure)")[0][0]
            lab.su(body.replace("  if cap !~ ", "  perform 1;" + chr(10) + "  if cap !~ ", 1))
            lab.su(migration)
    assert tuple(lab.su(FOLD)[0]) == BEFORE_0228
    lab.su(migration)
    assert lab.su(FOLD)[0][0] == AFTER_0228
    assert lab.su("select not has_function_privilege('authenticated', 'public.creative_price(uuid, text, text, jsonb)', 'EXECUTE')")[0][0]
