"""The vendor balance gate, as the channel pipeline's queue worker sees it (migration 0285, ledger BR-L-235).

Why it exists
-------------
0273 refuses a Studio job whose vendor account is KNOWN to be empty or below its floor, before the hold. A channel run is different:
its voice and footage vendors are picked when main.py starts, from the channel's ``tts_provider`` and, when the channel names none,
from the runner's own ``TTS_PROVIDER`` / ElevenLabs key (config.py), which the database cannot read. 0285's database gate refuses
what it can see before the hold; this module asks once more, here, with the provider the runner WILL use, before the worker opens
the hold or starts main.py. Without it, a run whose channel names no voice provider would pay for a topic, research, a script and a
fact-check and then die at the audio stage on an empty ElevenLabs account (CLAUDE.md #6).

What it does
------------
* ``run_vendors(kind, run_env, channel_voice=None)`` names what this run will call, by the same rules the pipeline applies:
  the voice for a ``daily`` run (config.TTS_PROVIDER's rule over the run's env), the video generator when the run makes video
  (model_switch.pipeline_uses' rule), the image generator when it makes images with something other than stock, and a repair's
  ``SCENE_REGEN_PROVIDER``.
* ``check(client, channel_id, kind, run_env)`` asks ``run_vendor_balance_state`` (service key) and answers
  (refusal or None, a warning to log or None). ``empty`` and ``low`` refuse; ``unknown`` and ``unresolved`` go on and are said in
  the log as NOT verified; ``ok`` and ``unchecked`` go on.
* It never substitutes: a refused run ends ``failed`` with the coded reason ``provider_unavailable`` and is not sent to another
  voice or another generator (CLAUDE.md #4).
* If the state cannot be read (network, 0285 or 0273 not applied), the run goes on and the worker says so: the database's own gate
  already refused what it knew before the hold was taken, and an unreadable reading is "unknown", never "enough" and never "empty".
* The text names the role and the provider, never an amount: the customer reads the code's sentence, the operator the text.

Stdlib only, plus ``requests`` imported lazily in the REST client, so the unit tests need no network.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass
from typing import List, Mapping, Optional, Tuple

logger = logging.getLogger(__name__)

#: The coded reason a refused run carries (modules/render_error.py, lib/job-errors.ts JOB_ERROR_CODES).
CODE = "provider_unavailable"

#: The states 0273's provider_balance_state and 0285's run_vendor_balance_state answer.
REFUSED = ("empty", "low")
NOT_VERIFIED = ("unknown", "unresolved")
STATES = ("ok", "low", "empty", "unknown", "unresolved", "unchecked")

_TRUE = ("1", "true", "yes", "on")


def _on(value: Optional[str]) -> bool:
    return (value or "").strip().lower() in _TRUE


class BalanceUnavailable(RuntimeError):
    """The state could not be read. Never carries a key or a response body."""


@dataclass(frozen=True)
class Vendor:
    role: str        # "voice" | "video" | "image" | "scene"
    provider: str    # the pipeline's own id, which is the id modules/provider_balance.py records readings under


@dataclass(frozen=True)
class Refusal:
    role: str
    provider: str
    state: str

    def text(self) -> str:
        return (f"the {self.role} provider {self.provider} is temporarily unavailable, so this run was not started "
                "(nothing was run, nothing was charged)")


def voice_provider(run_env: Mapping[str, str]) -> str:
    """The provider a run narrates with when its channel names none: config.TTS_PROVIDER's rule, read from the run's env (an empty
    TTS_PROVIDER is unset, exactly as there)."""
    explicit = (run_env.get("TTS_PROVIDER") or "").strip()
    if explicit:
        return explicit.lower()
    return "elevenlabs" if (run_env.get("ELEVENLABS_API_KEY") or "").strip() else "edge"


def run_vendors(kind: str, run_env: Mapping[str, str]) -> List[Vendor]:
    """The footage vendors this run will call (the voice is asked of the database with ``voice_provider`` as its fallback)."""
    out: List[Vendor] = []
    if kind == "repair":
        regen = (run_env.get("SCENE_REGEN_PROVIDER") or "").strip().lower()
        if regen:
            out.append(Vendor("scene", regen))
        return out
    video = (run_env.get("CHRONOS_VIDEO_PROVIDER") or "").strip().lower() or "minimax"
    if _on(run_env.get("CHRONOS_ENABLE_VIDEO_GEN")) or (video == "minimax" and _on(run_env.get("CHRONOS_ENABLE_MINIMAX_BROLL"))):
        out.append(Vendor("video", video))
    image = (run_env.get("CHRONOS_IMAGE_PROVIDER") or "").strip().lower()
    if _on(run_env.get("CHRONOS_ENABLE_IMAGE_GEN")) and image and image != "pexels":
        out.append(Vendor("image", image))
    return out


def parse_state(raw) -> dict:
    """The database's document, or BalanceUnavailable. A malformed answer is not "nothing is low"."""
    if not isinstance(raw, dict) or raw.get("state") not in STATES or not isinstance(raw.get("vendors"), list):
        raise BalanceUnavailable("run_vendor_balance_state: unreadable answer")
    for v in raw["vendors"]:
        if not isinstance(v, dict) or v.get("state") not in STATES:
            raise BalanceUnavailable("run_vendor_balance_state: unreadable answer")
    return raw


class BalanceRest:
    """``run_vendor_balance_state()`` over PostgREST with the service key (the worker's, never the Command Center's). Failures carry
    the HTTP status only."""

    def __init__(self, url: str, service_key: str, *, timeout: float = 10.0, session=None):
        import requests  # noqa: PLC0415 — keep imports light for the tests

        self.url = url.rstrip("/")
        self._key = service_key
        self._timeout = timeout
        self._http = session or requests.Session()

    def state(self, channel_id: str, kind: str, params: Mapping, scene_provider: Optional[str],
              voice_fallback: Optional[str]) -> dict:
        try:
            r = self._http.post(f"{self.url}/rest/v1/rpc/run_vendor_balance_state",
                                json={"p_channel": channel_id, "p_kind": kind, "p_params": dict(params),
                                      "p_scene_provider": scene_provider, "p_voice_fallback": voice_fallback},
                                headers={"apikey": self._key, "Authorization": f"Bearer {self._key}",
                                         "Content-Type": "application/json"},
                                timeout=self._timeout)
        except Exception as e:  # noqa: BLE001
            raise BalanceUnavailable(f"run_vendor_balance_state: {type(e).__name__}") from None
        if r.status_code >= 300:
            raise BalanceUnavailable(f"run_vendor_balance_state: HTTP {r.status_code} (are migrations 0273 and 0285 applied?)")
        try:
            return parse_state(r.json())
        except ValueError:
            raise BalanceUnavailable("run_vendor_balance_state: unreadable answer") from None


def check(client, channel_id: str, kind: str, run_env: Mapping[str, str]) -> Tuple[Optional[Refusal], Optional[str]]:
    """(the refusal that stops this run or None, a warning to log or None). ``client`` None = no check (no Supabase)."""
    if client is None or kind not in ("daily", "repair"):
        return None, None
    vendors = run_vendors(kind, run_env)
    params = {f"{v.role}_provider": v.provider for v in vendors if v.role in ("video", "image")}
    scene = next((v.provider for v in vendors if v.role == "scene"), None)
    try:
        st = client.state(channel_id, kind, params, scene, voice_provider(run_env) if kind == "daily" else None)
    except BalanceUnavailable as e:
        return None, f"vendor balance not verified ({e}); the run goes on, as it did before the gate existed"
    worst = next((v for v in st["vendors"] if v.get("state") == st["state"]), None)
    if st["state"] in REFUSED and worst is not None:
        return Refusal(str(worst.get("role") or "?"), str(worst.get("provider") or "?"), st["state"]), None
    unverified = [f"{v.get('role')}={v.get('provider') or 'not named'} ({v.get('state')})"
                  for v in st["vendors"] if v.get("state") in NOT_VERIFIED]
    if unverified:
        return None, "vendor balance not verified for " + ", ".join(unverified) + "; the run goes on"
    return None, None
