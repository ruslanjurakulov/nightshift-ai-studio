"""S6: is a Lyria song sung? The approved rule, the chunked separation it is measured with, and the client of the music-check
service that measures it.

THE RULE (docs/MEASUREMENT.md section 10, "Decision rule, approved 2026-11-28", set from run 46132895972: a smoke measurement,
n = 5). A song asked for as instrumental is refused as sung when ANY of these holds:

  1. ``returned_singing`` on Google's text block (modules/capabilities/google_interactions.py, unchanged);
  2. UMX: the share of seconds whose vocal stem is above -10 dB relative to the mix is at least 0.30;
  3. PANNs: the largest voice-class probability over 10 s windows is at least 0.10;
  4. UMX: the longest run of consecutive seconds above -10 dB is at least 10 s (section 10 signal 4, #994; provisional until a
     burst measurement).

A refusal is an after-completion ``bad_response``: refunded (the hold is released, never captured), never retried on another
model. A detector that did not run, timed out or answered something unreadable is ``check_did_not_run``, and the song is refused
too (rules 4 and 5): an absent number is never read as "no vocals".

WHERE IT RUNS. The detectors (torch, about 360 MB of weights) never load in the creative worker. A separate service,
tools/music_check_server.py, runs tools/vocal_activity.py's own detectors on one song at a time, in a child process per song, and
answers its numbers. ``MusicCheckClient`` is the worker's side of that: it sends the MP3 bytes and reads the numbers back.

    NIGHTSHIFT_MUSIC_CHECK_URL         the service, e.g. http://music-check:8765 (unset: every Lyria job is refused before any call)
    NIGHTSHIFT_MUSIC_CHECK_TOKEN       the shared secret the service requires on every request (the same value on both); without
                                       it, with the URL set, every Lyria job is refused before any call. Never logged or echoed
    NIGHTSHIFT_MUSIC_CHECK_TIMEOUT_S   how long one song's check may take, waiting for the service's lock included (default 900)

Nothing in this file imports numpy, torch or the measurement tool: the adapter imports it, every capability import reaches it
(the security workflow's environment has no numpy), and it must stay light. The chunked separation the service runs is
modules/vocal_chunks.py, imported only by tools/music_check_server.py.
"""

from __future__ import annotations

import json
import math
import time
import uuid
from dataclasses import dataclass
from typing import Callable, List, Mapping, Optional
from urllib.parse import urlsplit

# ── the rule ──────────────────────────────────────────────────────────────────────

#: docs/MEASUREMENT.md section 10, run 46132895972. Positives 0.661 to 0.849, negatives 0.000 and 0.054 (the saxophone hard
#: negative N2): the threshold sits 5.6 times above the worst negative and 2.2 times below the weakest positive.
UMX_STEP_DB = -10.0
UMX_SHARE_REFUSED_AT = 0.30
#: Same section and run. Positives 0.201 to 0.351, negatives 0.032 and 0.039: 2.6 times above the worst negative, 2 times below
#: the weakest positive. The maximum over ALL voice classes, because the winning class is not reliable (P1 read Humming, P2 Speech).
PANNS_VOICE_MAX_REFUSED_AT = 0.10
#: MEASUREMENT.md section 10 signal 4 (#994), from the same run: the longest run of consecutive seconds with the vocal stem above
#: -10 dB. Positives 14 to 34 s, negatives 0 (piano) and 4 s (the saxophone hard negative). Added fail-safe for a song sung only
#: for a short stretch (Breach BR-S6V-05): its share of the song stays under 0.30 however clearly UMX hears it, and PANNs then
#: has only one to three windows. PROVISIONAL: no burst sample was measured, so 10 s is confirmed or tuned by a burst measurement
#: before beta.
UMX_LONGEST_RUN_REFUSED_AT_S = 10
MEASURED_IN_RUN = "46132895972"

#: The numbers the service answers, by their wire names.
UMX_FIELD = "umx_share_above_minus10_db"
PANNS_FIELD = "panns_voice_max"
UMX_RUN_FIELD = "umx_longest_run_above_minus10_db_s"
#: A run longer than the longest song the measurement takes (tools/vocal_activity.MAX_DURATION_S) is not a measurement.
_MAX_RUN_S = 600

#: The job code of a check that did not run. Distinct from ``bad_response`` (it heard singing) so an operator sees which it was.
CHECK_DID_NOT_RUN = "check_did_not_run"
#: The job code of a Lyria job ended before it was submitted because its music check cannot take the song (no URL, out of reach,
#: short of memory, a full queue). Nothing was sent; never a failover.
MUSIC_CHECK_UNAVAILABLE = "music_check_unavailable"


class CheckDidNotRun(Exception):
    """The vocal check has no numbers for this song. Never a verdict of "instrumental"."""


@dataclass(frozen=True)
class Signals:
    umx_share_above: float
    panns_voice_max: float
    #: None: not measured. A missing number never reads as 0 s (``sung_by``).
    umx_longest_run_s: Optional[float] = None


def _share(value, name: str) -> float:
    # bool is an int in Python: True must not read as a share of 1.0.
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise CheckDidNotRun(f"the {name} is missing or not a number")
    try:
        v = float(value)
    except OverflowError:   # BR-S6V-09: an integer too big for a float is valid JSON and a Python int
        raise CheckDidNotRun(f"the {name} is not a number between 0 and 1") from None
    if not math.isfinite(v) or v < 0.0 or v > 1.0:
        raise CheckDidNotRun(f"the {name} is not a number between 0 and 1")
    return v


def _seconds(value, name: str) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise CheckDidNotRun(f"the {name} is missing or not a number")
    try:
        v = float(value)
    except OverflowError:   # BR-S6V-09, as in _share
        raise CheckDidNotRun(f"the {name} is not a number of seconds between 0 and {_MAX_RUN_S}") from None
    if not math.isfinite(v) or v < 0.0 or v > _MAX_RUN_S:
        raise CheckDidNotRun(f"the {name} is not a number of seconds between 0 and {_MAX_RUN_S}")
    return v


def parse_signals(obj) -> Signals:
    """The service's answer as ``Signals``, or ``CheckDidNotRun``. Every number must be there: one detector's number never
    stands in for another's (each one alone separated the five samples, but the rule is all of them)."""
    if not isinstance(obj, Mapping):
        raise CheckDidNotRun("the music check answered something that is not a JSON object")
    return Signals(_share(obj.get(UMX_FIELD), "UMX vocal share"), _share(obj.get(PANNS_FIELD), "PANNs voice maximum"),
                   _seconds(obj.get(UMX_RUN_FIELD), "UMX longest run"))


def signals_from_measurement(measured: Mapping) -> Signals:
    """The rule's numbers out of ``tools/vocal_activity.measure()``'s result. A song whose every second is digital silence
    has no UMX share at all (ratio_summary says so), and that is a check that did not run, not a share of zero."""
    try:
        step = measured["umx_vocal_to_mix"]["thresholds"][f"{UMX_STEP_DB:g}"]
        umx, run = step["share_above"], step["longest_run_s"]
    except (KeyError, TypeError):
        raise CheckDidNotRun("the UMX measurement has no share above -10 dB (every second silent, or no stem)") from None
    try:
        panns = measured["panns"]["voice_max"]
    except (KeyError, TypeError):
        raise CheckDidNotRun("the PANNs measurement has no voice maximum") from None
    return Signals(_share(umx, "UMX vocal share"), _share(panns, "PANNs voice maximum"), _seconds(run, "UMX longest run"))


def sung_by(signals: Signals) -> List[str]:
    """Which audio signals call this song sung (empty: none). Pure: the thresholds above, nothing else. A song no present signal
    calls sung, with a signal missing, is ``CheckDidNotRun``: the missing one might have."""
    out = []
    if signals.umx_share_above >= UMX_SHARE_REFUSED_AT:
        out.append(f"UMX vocal share above {UMX_STEP_DB:g} dB {signals.umx_share_above:.3f} >= {UMX_SHARE_REFUSED_AT:.2f}")
    if signals.panns_voice_max >= PANNS_VOICE_MAX_REFUSED_AT:
        out.append(f"PANNs voice maximum {signals.panns_voice_max:.3f} >= {PANNS_VOICE_MAX_REFUSED_AT:.2f}")
    run = signals.umx_longest_run_s
    if run is not None and run >= UMX_LONGEST_RUN_REFUSED_AT_S:
        out.append(f"UMX longest run above {UMX_STEP_DB:g} dB {run:g} s >= {UMX_LONGEST_RUN_REFUSED_AT_S} s")
    if not out and run is None:
        raise CheckDidNotRun("the UMX longest run was not measured")
    return out


def refused_as_sung(returned_singing: bool, signals: Optional[Signals]) -> bool:
    """The whole rule. ``signals`` None means the audio check did not run, and that is never an acceptance."""
    if returned_singing:
        return True
    if signals is None:
        raise CheckDidNotRun("the audio check did not run")
    return bool(sung_by(signals))


# ── the client ────────────────────────────────────────────────────────────────────

URL_ENV = "NIGHTSHIFT_MUSIC_CHECK_URL"
TIMEOUT_ENV = "NIGHTSHIFT_MUSIC_CHECK_TIMEOUT_S"
#: The caller authentication of the music-check service (BR-S6V-06/07: without it, anything on the worker's network could take
#: its upload slots or fill its waiting book). The service and the creative worker read the same variable.
TOKEN_ENV = "NIGHTSHIFT_MUSIC_CHECK_TOKEN"
#: ``openssl rand -hex 32`` gives 64; 32 characters is the floor either side accepts.
MIN_TOKEN_CHARS = 32
#: Characters a header value carries as is (hex and base64 both fit), so a token is never re-encoded on the way.
_TOKEN_OK = frozenset("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-._~+/=")
TOKEN_REMEDY = (f"{TOKEN_ENV} must be set, on the music-check service and on the creative worker, to the same random value of at "
                f"least {MIN_TOKEN_CHARS} characters, using only letters, digits and - . _ ~ + / = (generate it on the server: "
                f"openssl rand -hex 32)")
#: One 3-minute song took 17 to 27 s of UMX and 5.6 to 7.2 s of PANNs on a 2-core runner, plus a model load per song (the child
#: process). The creative worker runs up to 4 jobs at once and the service checks one song at a time, so a song may first wait
#: for three others: 900 s covers four songs of about a minute each with a margin of more than three times.
DEFAULT_TIMEOUT_S = 900.0
MIN_TIMEOUT_S, MAX_TIMEOUT_S = 30.0, 3600.0
CONNECT_TIMEOUT_S = 5.0
#: How long to wait before asking again when the service answers "busy" (another song holds its lock).
BUSY_RETRY_S = 3.0
NOT_CONFIGURED_REMEDY = (f"the music check is not configured on this worker: set {URL_ENV} to the music-check service "
                         "(tools/music_check_server.py); no Lyria song is made without it")


class MusicCheckNotReady(Exception):
    """The service cannot check a song now (unreachable, or not enough memory). Raised BEFORE anything is paid for."""


def timeout_from(env: Mapping[str, str]) -> float:
    raw = (env.get(TIMEOUT_ENV) or "").strip()
    if not raw:
        return DEFAULT_TIMEOUT_S
    try:
        v = float(raw)
    except ValueError:
        raise ValueError(f"{TIMEOUT_ENV} is not a number of seconds") from None
    if not math.isfinite(v) or not MIN_TIMEOUT_S <= v <= MAX_TIMEOUT_S:
        raise ValueError(f"{TIMEOUT_ENV} must be between {MIN_TIMEOUT_S:g} and {MAX_TIMEOUT_S:g} seconds")
    return v


def checked_token(raw: Optional[str]) -> str:
    """The token, or ValueError naming only the variable (CLAUDE.md rule 1: never the value, its length or any part of it)."""
    token = (raw or "").strip()
    if len(token) < MIN_TOKEN_CHARS or not set(token) <= _TOKEN_OK:
        raise ValueError(TOKEN_REMEDY)
    return token


def auth_header(token: str) -> str:
    return "Bearer " + token


def checked_url(raw: str) -> str:
    """``raw`` without a trailing slash when it is a plain http(s) address with a host and no user, query or fragment."""
    parts = urlsplit((raw or "").strip())
    if parts.scheme not in ("http", "https") or not parts.hostname or parts.username or parts.password \
            or parts.query or parts.fragment:
        raise ValueError(f"{URL_ENV} must be an http(s) address such as http://music-check:8765")
    return f"{parts.scheme}://{parts.netloc}{parts.path.rstrip('/')}"


#: L1: a song is not paid for when this many are already in flight or waiting at the service (the creative worker runs 4 at once
#: and the service checks one): it would only be starved past its timeout and refused after Google made it.
MAX_QUEUE_DEPTH = 2
#: The client's own id for one song's check, so the service counts a song that is asked to wait once, however often it asks.
REQUEST_ID_HEADER = "X-Music-Check-Id"
#: The most of an answer that is read: the numbers are a few hundred bytes.
MAX_ANSWER_BYTES = 65536


#: ready()'s own budget: a service that cannot say whether it is ready within this is not ready.
READY_BUDGET_S = 15.0
UNAUTHORIZED_REMEDY = f"the music-check service refused this worker's {TOKEN_ENV}: set it to the service's value"


class MusicCheckClient:
    def __init__(self, url: str, *, token: str, timeout_s: float = DEFAULT_TIMEOUT_S,
                 sleep: Callable[[float], None] = time.sleep, clock: Callable[[], float] = time.monotonic):
        import requests

        self.url = checked_url(url)
        self.timeout_s = float(timeout_s)
        # Its own session, never a caller's: the service is on the worker's own network, so no proxy from the environment may
        # stand in front of it (trust_env off), and that setting must not leak into anyone else's requests. The token rides on
        # this session only, so no other request of the worker can carry it (and redirects are never followed, _call).
        self.session = requests.Session()
        self.session.trust_env = False
        self.session.headers["Authorization"] = auth_header(checked_token(token))
        self.sleep = sleep
        self.clock = clock

    @classmethod
    def from_env(cls, env: Mapping[str, str], **kw) -> Optional["MusicCheckClient"]:
        """None when the URL is not set. A URL, token or timeout that is set but malformed raises, and so does a URL without its
        token (ValueError naming the variable): a typo is not "not configured"."""
        raw = (env.get(URL_ENV) or "").strip()
        if not raw:
            return None
        return cls(raw, token=checked_token(env.get(TOKEN_ENV)), timeout_s=timeout_from(env), **kw)

    def ready(self) -> None:
        """Raises ``MusicCheckNotReady`` with the remedy unless the service answers that it can check a song now: reachable, with
        the memory, and with fewer than ``MAX_QUEUE_DEPTH`` songs in flight or waiting. A depth that is not reported is not 0."""
        try:
            status, body = self._call("GET", "/ready", None, {}, self.clock() + READY_BUDGET_S, read_timeout=10.0,
                                      budget_s=READY_BUDGET_S)
        except CheckDidNotRun as e:
            raise MusicCheckNotReady(f"the music-check service did not answer ({e}): start it, or fix {URL_ENV}") from None
        if status == 401:
            raise MusicCheckNotReady(UNAUTHORIZED_REMEDY)
        body = body if isinstance(body, dict) else {}
        if status != 200 or body.get("ready") is not True:
            remedy = body.get("remedy") if isinstance(body.get("remedy"), str) else None
            raise MusicCheckNotReady((remedy or f"the music-check service is not ready (HTTP {status})")[:300])
        depth = body.get("depth")
        if isinstance(depth, bool) or not isinstance(depth, int) or depth < 0:
            raise MusicCheckNotReady("the music-check service did not report its queue; update it")
        if depth >= MAX_QUEUE_DEPTH:
            raise MusicCheckNotReady(f"the music check already has {depth} songs in flight or waiting; try again in a few minutes")

    def _call(self, method: str, path: str, data, headers, deadline: float, *, read_timeout: Optional[float] = None,
              budget_s: Optional[float] = None):
        """(status, parsed JSON or None), read by streaming against ``deadline`` (BR-S6V-01): ``requests``' read timeout is per
        socket read, so an answer sent one byte at a time would outlast any timeout. Past the deadline the connection is dropped
        and nothing that arrived is used. ``budget_s`` is what the messages name (ready()'s 15 s, or the whole check's)."""
        import requests

        budget = self.timeout_s if budget_s is None else budget_s
        left = deadline - self.clock()
        if left <= 0:
            raise CheckDidNotRun(f"the music check did not answer within {budget:g} s")
        try:
            r = self.session.request(method, self.url + path, data=data, headers=headers, stream=True, allow_redirects=False,
                                     timeout=(min(CONNECT_TIMEOUT_S, left), min(left, read_timeout or left)))
        except requests.exceptions.Timeout:
            raise CheckDidNotRun(f"the music check did not answer within {budget:g} s") from None
        except Exception as e:
            raise CheckDidNotRun(f"the music-check service could not be reached ({type(e).__name__})") from None
        try:
            buf = bytearray()
            while True:
                if self.clock() >= deadline:
                    raise CheckDidNotRun(f"the music check did not answer within {budget:g} s")
                try:
                    chunk = r.raw.read1(8192)
                except Exception as e:
                    raise CheckDidNotRun(f"the music check's answer was cut off ({type(e).__name__})") from None
                if not chunk:
                    break
                buf += chunk
                if len(buf) > MAX_ANSWER_BYTES:
                    return r.status_code, None
            if self.clock() >= deadline:
                raise CheckDidNotRun(f"the music check did not answer within {budget:g} s")
        finally:
            r.close()
        try:
            return r.status_code, json.loads(bytes(buf).decode("utf-8")) if buf else None
        except (ValueError, UnicodeDecodeError):
            return r.status_code, None

    def measure(self, audio: bytes, mime: str = "audio/mpeg") -> Signals:
        """The song's numbers, or ``CheckDidNotRun``. Waits (asking again) while the service is busy with another song,
        until the timeout, which is a deadline for the whole check; every other answer that is not the three numbers is a check
        that did not run."""
        deadline = self.clock() + self.timeout_s
        headers = {"Content-Type": mime, REQUEST_ID_HEADER: uuid.uuid4().hex}
        while True:
            status, body = self._call("POST", "/check", audio, headers, deadline, budget_s=self.timeout_s)
            if status == 401:
                raise CheckDidNotRun(UNAUTHORIZED_REMEDY)
            if status == 503 and isinstance(body, dict) and body.get("code") == "busy":
                self.sleep(min(BUSY_RETRY_S, max(0.0, deadline - self.clock())))
                continue
            if status != 200:
                code = body.get("code") if isinstance(body, dict) and isinstance(body.get("code"), str) else None
                remedy = body.get("remedy") if isinstance(body, dict) and isinstance(body.get("remedy"), str) else None
                said = "; ".join(x[:200] for x in (code, remedy) if x)
                raise CheckDidNotRun(f"the music check answered HTTP {status}" + (f" ({said})" if said else ""))
            return parse_signals(body)
