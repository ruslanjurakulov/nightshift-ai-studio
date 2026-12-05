"""The media library's worker side — migration 0038.

Uploads: the Command Center never writes an asset. Its route streams a body
into the ``media_staging`` volume as ``<ticket>.upload`` (a name made of the
ticket's uuid and nothing else) and marks the ticket ``uploaded``. This module,
run by ``tools/media_worker.py``, then for each ticket:

1. measures the staged file itself (the size the browser or the route claimed
   is not trusted) and refuses empty or over-declared files;
2. sniffs the type from the first bytes of the CONTENT (:func:`sniff`) — not
   from the extension and not from the declared type — and refuses anything
   that is not on the allowlist, or whose kind disagrees with the declared
   type or the filename's extension (a PNG called ``clip.mp4`` is refused);
3. (HEIC / HEIF photos, migration 0044: no ffprobe — ffmpeg cannot decode
   them. The brand and an image item are checked in the container, then
   pillow-heif decodes a COPY in a child process with memory / CPU / time
   limits, after the header's size was checked: 100 megapixels and 16384 px a
   side. A failed or over-limit decode rejects the ticket.)
   ffprobes it with the demuxer FORCED to the sniffed format and only the
   ``file`` protocol allowed, so a playlist or concat script dressed up as
   media cannot make ffmpeg open other files or URLs; confirms the streams
   match the kind (a video has a real video stream, audio has audio);
4. copies it to ``media/<aa>/<uuid>/original`` — the asset id is chosen here,
   and every path is derived from it alone — hashing while copying, and makes
   a JPEG thumbnail (images, video), a 480p H.264 proxy (video) that any
   browser can play, and — for a HEIC / HEIF — a JPEG ``display`` copy (long
   side <= 2048) because most browsers cannot show the original, which is
   stored untouched. Every ffmpeg that decodes the file runs under
   ``ffmpeg_limits`` (an address-space limit, pinned thread counts, a frame
   size cap in the decoder and a time limit proportionate to the declared
   work), and a decode that met a bigger frame than declared is refused;
5. registers the row (``register_asset``, service role) or rejects the ticket
   with a reason word (``reject_media_upload``), then deletes the staged file.
   The folder a file lands in (migration 0051) is NOT the worker's to say:
   register_asset reads it from the ticket and re-checks it there (a folder
   deleted meanwhile means All files), so nothing here passes one on. The same goes for the parent of an edited picture (migration 0128):
   register_asset reads it from the ticket and re-checks it there (same organization, live, an image, and the new file an image), so
   the worker passes no parent for an upload either.

Deleted assets: ``soft_delete_asset`` (a member) hides the row; the worker
removes ``media/<aa>/<uuid>/`` and ``mark_asset_purged`` gives the bytes back
to the organization's quota.

Nothing secret is logged: ticket / asset ids, reason words and exception types.
"""

from __future__ import annotations

import hashlib
import importlib
import json
import logging
import os
import re
import shutil
import subprocess
import sys
import threading
import time
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Callable, Dict, List, Mapping, Optional, Sequence, Tuple

from modules import ffmpeg_limits, render_spec

logger = logging.getLogger(__name__)

# ── the allowlist (mirrors 0038's media_mime_kind / media_ext_mime) ──────────

#: Allowed MIME type -> kind. SVG, HTML, PDF, archives and executables are
#: absent on purpose. tests/test_media_library.py pins this equal to the SQL.
ALLOWED_MIME: Dict[str, str] = {
    "image/jpeg": "image",
    "image/png": "image",
    "image/webp": "image",
    "image/gif": "image",
    "image/heic": "image",
    "image/heif": "image",
    "video/mp4": "video",
    "video/quicktime": "video",
    "video/webm": "video",
    "video/x-matroska": "video",
    "audio/mpeg": "audio",
    "audio/mp4": "audio",
    "audio/wav": "audio",
    "audio/ogg": "audio",
    "audio/flac": "audio",
    "audio/aac": "audio",
    "audio/webm": "audio",
    "text/vtt": "caption",
    "application/x-subrip": "caption",
}

#: Filename extension -> MIME type.
EXT_MIME: Dict[str, str] = {
    "jpg": "image/jpeg", "jpeg": "image/jpeg", "png": "image/png", "webp": "image/webp", "gif": "image/gif",
    "heic": "image/heic", "heif": "image/heif",
    "mp4": "video/mp4", "m4v": "video/mp4", "mov": "video/quicktime", "webm": "video/webm",
    "mkv": "video/x-matroska",
    "mp3": "audio/mpeg", "m4a": "audio/mp4", "wav": "audio/wav", "ogg": "audio/ogg", "oga": "audio/ogg",
    "flac": "audio/flac", "aac": "audio/aac",
    "vtt": "text/vtt", "srt": "application/x-subrip",
}

#: HEIC / HEIF photos (0044). Deliberately NOT in DEMUXER: ffprobe and ffmpeg
#: never open them (the ffmpeg here cannot decode HEIF); pillow-heif does, in
#: a child process (modules/heic_decode.py).
HEIF_MIMES = frozenset({"image/heic", "image/heif"})

#: The demuxer ffprobe / ffmpeg are forced to for each sniffed type. Forcing it
#: is the point: auto-detection is what lets an .m3u8 or ffconcat script
#: pretend to be a video and pull in other files.
DEMUXER: Dict[str, str] = {
    "image/jpeg": "jpeg_pipe",
    "image/png": "png_pipe",
    "image/webp": "webp_pipe",
    "image/gif": "gif",
    "video/mp4": "mov",
    "video/quicktime": "mov",
    "audio/mp4": "mov",
    "video/webm": "matroska",
    "video/x-matroska": "matroska",
    "audio/webm": "matroska",
    "audio/mpeg": "mp3",
    "audio/wav": "wav",
    "audio/ogg": "ogg",
    "audio/flac": "flac",
    "audio/aac": "aac",
}

#: Files an asset may have, and their names inside its directory.
VARIANT_FILES: Dict[str, str] = {"original": "original", "thumb": "thumb.jpg", "proxy": "proxy.mp4",
                                 "display": "display.jpg"}

CAPTION_MAX_BYTES = 2 * 1024 * 1024
MAX_SIDE = 16384
MAX_DURATION_S = 86400.0
THUMB_SIDE = 480
PROXY_SHORT_SIDE = 480
#: Staged files older than this are debris (a ticket lives at most 24 h in
#: 'uploaded' before the database expires it).
STAGING_MAX_AGE_S = 26 * 3600
PROBE_TIMEOUT_S = 60
THUMB_TIMEOUT_S = 120
PROXY_TIMEOUT_S = 2 * 3600
#: Picture area cap: HEIC is checked on its header before decoding (0044);
#: JPEG/PNG/WebP/GIF on the probed size (BR-C-001); every video stream of a
#: video, cover art included (BR-D-001); the larger of the display and the
#: coded frame (BR-E-001). The probe sees only the first frames, so ffmpeg's
#: decoder is held to it too, on every frame (``decoder_cap``, BR-L-004;
#: render_spec.DECODE_MAX_PIXELS, a test pins them equal).
MAX_PIXELS = 100_000_000
#: The same cap for a video, lower (BR-L-010): a video decodes every frame,
#: each holding reference frames, so its memory and time are a multiple of
#: the frame. 8192x4352 is HEVC level 6's largest picture: 8K UHD (7680x4320)
#: and 8K DCI (8192x4320) are accepted, as is the H.264 coded height of 8K
#: DCI (4352), in either orientation. Phones and cameras record at most 8K.
VIDEO_MAX_PIXELS = 8192 * 4352
#: Decode budget of one video (BR-L-010): its frame area (the larger of the
#: display and coded sizes) x frame rate x duration, in pixels. 10^12 is
#: about 16 minutes of 8K at 30 fps, 33 minutes of 4K at 60, 67 of 4K at 30,
#: 4.4 hours of 1080p at 30 and 10 hours of 720p at 30. Above it the proxy
#: alone would need hours of the one-at-a-time media worker; refused before
#: any decode with ``too_long``.
DECODE_BUDGET_PX = 10 ** 12
#: Frame rate assumed when the probe reads none, or an implausible one.
ASSUMED_FPS = 60.0
MAX_PLAUSIBLE_FPS = 240.0
#: The proxy's time limit follows the decode work the probe declared, not a
#: flat PROXY_TIMEOUT_S (which stays the ceiling): base + pixels / rate +
#: bytes / rate, and never less than PROXY_S_PER_S per second of video.
#: Measured with the bundled ffmpeg 7.0.2 and the proxy's own limits (two
#: decoder threads), on ONE cpu: HEVC 10-bit decodes at 190-197 Mpx/s, H.264
#: at 383 Mpx/s or more; CABAC at 20-40 Mbit/s is bound by bytes, about
#: 5.6-5.8 MB/s. The rates below are less than half of every one of those
#: (halved after Lens round 6, BR-L-016: the first margin was 1.34x for an
#: honest HEVC 4K60 10-bit clip on one cpu). The floor is for a file whose
#: FIRST frame is small: a meeting recording that starts at 320x180 and
#: switches to 1080p declares almost no pixel work, and its proxy took
#: 0.1585 s per second of video on one cpu (Lens). A crafted file that
#: decodes slower than all of this is still stopped at its limit, and never
#: later than PROXY_TIMEOUT_S.
PROXY_TIMEOUT_BASE_S = 120.0
PROXY_PX_PER_S = 75e6
PROXY_BYTES_PER_S = 1.25e6
PROXY_S_PER_S = 0.25
DISPLAY_SIDE = 2048
HEIC_DECODE_TIMEOUT_S = 120
HEIC_DECODE_CPU_S = 90
#: Address-space limit of the decoding child. The container's own memory limit
#: (4 GiB) is the hard wall; this makes the child fail before it gets there.
HEIC_DECODE_MEM_BYTES = 3 * 1024 ** 3
#: The ``meta`` box of an image is read whole to find its handler; real files
#: have tens of kB, a tile-heavy grid a few hundred.
HEIF_META_MAX_BYTES = 8 * 1024 * 1024
HEARTBEAT_S = 30.0
COPY_CHUNK = 1024 * 1024

_UUID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")


class StoreUnavailable(Exception):
    """The database could not be reached to record the result. The ticket is
    left as it is (its heartbeat goes stale and the claim sweep hands it out
    again, up to three attempts) and the staged file is kept for that retry."""


class IngestReject(Exception):
    """End a ticket as rejected with a reason word the page can translate."""

    def __init__(self, reason: str, detail: str = ""):
        super().__init__(reason)
        self.reason = reason
        self.detail = detail[:500]


# ── paths: derived from ids, nothing else ────────────────────────────────────


def canonical_id(value) -> str:
    """A lower-case canonical uuid, or ValueError. Anything with a slash, a
    dot, a NUL or any other character is refused here, before it can reach a
    path."""
    s = str(value or "")
    if not _UUID_RE.match(s):
        raise ValueError("not a canonical uuid")
    return s


def storage_key(asset_id) -> str:
    """``<first two hex chars>/<uuid>`` — the SQL generated column, in Python."""
    aid = canonical_id(asset_id)
    return f"{aid[:2]}/{aid}"


def asset_dir(media_root: Path, asset_id) -> Path:
    return Path(media_root) / storage_key(asset_id)


def asset_file(media_root: Path, asset_id, variant: str) -> Path:
    name = VARIANT_FILES.get(variant)
    if name is None:
        raise ValueError("unknown variant")
    return asset_dir(media_root, asset_id) / name


def staged_path(staging_root: Path, ticket_id) -> Path:
    """``<staging>/<ticket uuid>.upload`` — the name the web route writes."""
    return Path(staging_root) / f"{canonical_id(ticket_id)}.upload"


# ── the type, from the content ───────────────────────────────────────────────

_MP4_AUDIO_BRANDS = {b"M4A ", b"M4B ", b"M4P "}
_SRT_TIME = re.compile(r"^\d{1,2}:\d{2}:\d{2}[,.]\d{3}\s+-->\s+\d{1,2}:\d{2}:\d{2}[,.]\d{3}")


#: Major brands of an HEVC-coded still (or image sequence) in a HEIF file.
_HEIC_BRANDS = frozenset({b"heic", b"heix", b"hevc", b"hevx"})
#: The generic HEIF brands: they say "an image collection", not which codec.
_HEIF_GENERIC_BRANDS = frozenset({b"mif1", b"msf1"})
#: AVIF shares mif1; it is not accepted.
_AVIF_BRANDS = frozenset({b"avif", b"avis"})


def _ftyp_brands(head: bytes) -> Optional[List[bytes]]:
    """The major brand and the compatible brands of a leading ``ftyp`` box, or
    None. Only a plain 32-bit box size is read, bounded by the head."""
    if len(head) < 16 or head[4:8] != b"ftyp":
        return None
    size = int.from_bytes(head[0:4], "big")
    if size < 16:  # 0 and 1 (to-end / 64-bit size) are not what a photo writes
        return None
    end = min(size, len(head))
    brands = [head[8:12]]
    brands += [head[i:i + 4] for i in range(16, end - 3, 4)]  # [12:16] is the minor version
    return brands


def _heif_brands(head: bytes) -> Tuple[bool, Optional[str]]:
    """(this is a HEIF-family file, its type). AVIF is (True, None): a file the
    HEIF rules recognise and refuse, so it never falls through to video/mp4.
    ``image/heic`` for an HEVC major brand, ``image/heif`` for a generic
    mif1 / msf1 major brand that lists an HEVC brand as compatible (without one
    the codec is not HEVC: AVIF, JPEG, ... — not accepted)."""
    brands = _ftyp_brands(head)
    if brands is None:
        return False, None
    if any(b in _AVIF_BRANDS for b in brands):
        return True, None
    if brands[0] in _HEIC_BRANDS:
        return True, "image/heic"
    if brands[0] in _HEIF_GENERIC_BRANDS:
        if any(b in _HEIC_BRANDS for b in brands[1:]):
            return True, "image/heif"
        # mif1 with no HEVC brand: not an accepted picture, and not a video.
        return True, None
    return False, None


def sniff(head: bytes) -> Optional[str]:
    """The MIME type the first bytes of a file say it is, or None when it is
    none of the allowed kinds. Order matters: JPEG's FF D8 is checked before
    the MPEG-audio frame sync that also starts with FF."""
    if len(head) < 4:
        return None
    if head.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if head.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if head[:6] in (b"GIF87a", b"GIF89a"):
        return "image/gif"
    if head[:4] == b"RIFF" and len(head) >= 12:
        if head[8:12] == b"WEBP":
            return "image/webp"
        if head[8:12] == b"WAVE":
            return "audio/wav"
        return None
    if len(head) >= 12 and head[4:8] == b"ftyp":
        brand = head[8:12]
        # HEIC / HEIF before the generic MP4 fallthrough (an iPhone photo is
        # an ISO-BMFF file whose brand would otherwise read as video/mp4).
        found, heif = _heif_brands(head)
        if found:
            return heif  # a HEIF type, or None for AVIF
        if brand == b"qt  ":
            return "video/quicktime"
        if brand in _MP4_AUDIO_BRANDS:
            return "audio/mp4"
        return "video/mp4"
    if head.startswith(b"\x1a\x45\xdf\xa3"):
        window = head[:4096]
        if b"webm" in window:
            return "video/webm"
        if b"matroska" in window:
            return "video/x-matroska"
        return None
    if head.startswith(b"OggS"):
        return "audio/ogg"
    if head.startswith(b"fLaC"):
        return "audio/flac"
    if head.startswith(b"ID3"):
        return "audio/mpeg"
    if head[0] == 0xFF and (head[1] & 0xF6) == 0xF0:
        return "audio/aac"  # ADTS: sync + layer 00
    if head[0] == 0xFF and (head[1] & 0xE0) == 0xE0 and (head[1] & 0x06) != 0:
        return "audio/mpeg"  # MPEG audio frame sync, layer I-III
    text = _as_text(head)
    if text is not None:
        body = text.lstrip("﻿")
        if body.startswith("WEBVTT") and (len(body) == 6 or body[6] in " \t\r\n"):
            return "text/vtt"
        lines = [ln.strip() for ln in body.splitlines() if ln.strip()]
        if len(lines) >= 2 and lines[0].isdigit() and _SRT_TIME.match(lines[1]):
            return "application/x-subrip"
    return None


def _as_text(head: bytes) -> Optional[str]:
    if b"\x00" in head:
        return None
    try:
        return head.decode("utf-8")
    except UnicodeDecodeError:
        # The head may end mid-character; retry without the last 3 bytes.
        try:
            return head[:-3].decode("utf-8") if len(head) > 3 else None
        except UnicodeDecodeError:
            return None


def extension_mime(name: str) -> Tuple[bool, Optional[str]]:
    """(has an extension, the type it names or None)."""
    m = re.search(r"\.([A-Za-z0-9]{1,5})$", name or "")
    if not m:
        return False, None
    return True, EXT_MIME.get(m.group(1).lower())


def _boxes(buf: bytes, limit: int = 64):
    """(type, payload) of the boxes laid end to end in ``buf``: 32-bit sizes
    only, at most ``limit`` boxes, stopping at anything that does not fit."""
    pos, n = 0, 0
    while pos + 8 <= len(buf) and n < limit:
        size = int.from_bytes(buf[pos:pos + 4], "big")
        if size < 8 or pos + size > len(buf):
            return
        yield buf[pos + 4:pos + 8], buf[pos + 8:pos + size]
        pos += size
        n += 1


def heif_has_image_item(path: Path) -> bool:
    """A HEIF brand alone is not a picture: the file must carry a ``meta`` box
    whose handler is ``pict`` and that names a primary item (``pitm``). The
    top-level boxes are walked with seeks (an ``mdat`` is skipped, never read),
    at most 64 of them, and ``meta`` is read only up to HEIF_META_MAX_BYTES.
    The decode that follows is the real arbiter; this keeps an empty or
    sequence-only container from being treated as a photo."""
    try:
        with open(path, "rb") as f:
            total = os.fstat(f.fileno()).st_size
            pos = 0
            for _ in range(64):
                f.seek(pos)
                hdr = f.read(8)
                if len(hdr) < 8:
                    return False
                size = int.from_bytes(hdr[:4], "big")
                if size == 1:
                    ext = f.read(8)
                    if len(ext) < 8:
                        return False
                    size, body = int.from_bytes(ext, "big"), 16
                elif size == 0:
                    size, body = total - pos, 8
                else:
                    body = 8
                if size < body or pos + size > total:
                    return False
                if hdr[4:8] == b"meta":
                    if size > HEIF_META_MAX_BYTES:
                        return False
                    payload = f.read(size - body)
                    # meta is a FullBox: 4 bytes of version / flags, then boxes.
                    kids = dict(_boxes(payload[4:], 256))
                    hdlr = kids.get(b"hdlr")
                    return bool(hdlr is not None and len(hdlr) >= 12 and hdlr[8:12] == b"pict"
                                and b"pitm" in kids)
                pos += size
    except OSError:
        return False
    return False


#: Containers whose first bytes cannot say whether they hold a picture: an
#: .m4a is often written with a generic MP4 brand, a sound-only .webm looks
#: like any WebM. For these, ffprobe's streams settle the kind afterwards.
_EITHER_KIND = {"video/mp4": {"video", "audio"}, "video/webm": {"video", "audio"}}


def check_declared(sniffed: str, declared_mime: str, original_name: str) -> None:
    """The content decides the type; the declared type and the extension must
    at least name the same KIND, or it is a spoof and is refused."""
    kinds = _EITHER_KIND.get(sniffed, {ALLOWED_MIME[sniffed]})
    kind = ALLOWED_MIME[sniffed]
    if ALLOWED_MIME.get(declared_mime) not in kinds:
        raise IngestReject("type_mismatch", f"the file is {kind}, not what was declared")
    has_ext, ext_mime = extension_mime(original_name)
    if has_ext and ALLOWED_MIME.get(ext_mime or "") not in kinds:
        raise IngestReject("extension_mismatch", f"the file is {kind}; its name says otherwise")
    # HEIC / HEIF (0044): the same kind is not enough. A declared HEIF type or a
    # .heic / .heif name REQUIRES HEIF content (a PNG or JPEG renamed .heic is
    # refused). The reverse is fine: HEIC content named .jpg is accepted and
    # stored as image/heic, because the content decides the type.
    if sniffed not in HEIF_MIMES:
        if declared_mime in HEIF_MIMES:
            raise IngestReject("type_mismatch", f"the file is {sniffed.split('/')[-1]}, not a HEIC / HEIF image")
        if has_ext and ext_mime in HEIF_MIMES:
            raise IngestReject("extension_mismatch", "the name says HEIC / HEIF; the content is not")


# ── ffprobe ──────────────────────────────────────────────────────────────────


@dataclass(frozen=True)
class Probe:
    kind: str
    mime: str
    width: Optional[int]
    height: Optional[int]
    duration: Optional[float]
    #: A video's decode work (``decode_work``): frame area (display or coded,
    #: whichever is larger) x frame rate x duration. None for anything else.
    work_px: Optional[float] = None


def probe_command(exe: str, path: Path, mime: str) -> List[str]:
    # -count_packets: the header's rate and length are the uploader's words;
    # the packets are what a decoder decodes (BR-L-211, ``measured_rate``).
    return [exe, "-v", "error", "-protocol_whitelist", "file", "-f", DEMUXER[mime], "-count_packets",
            "-print_format", "json", "-show_format", "-show_streams", str(path)]


def _num(v) -> Optional[float]:
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return f if f == f and f not in (float("inf"), float("-inf")) else None


def _coded_side(v) -> int:
    """A ``coded_width`` / ``coded_height`` from ffprobe, or 0 when it is
    missing, not a number or not positive. 0 means "absent": the caller then
    falls back to the display size, never to something smaller."""
    n = _num(v)
    return int(n) if n is not None and n > 0 else 0


def _check_frame(s: Mapping, width: int, height: int, cap: Optional[int] = None) -> Tuple[int, int]:
    """Hold one picture stream to MAX_SIDE and MAX_PIXELS on the frame the
    decoder allocates, not only the one it displays (BR-E-001). ffprobe's
    ``width`` / ``height`` are the display size after the stream's crop
    window; libavcodec decodes the whole ``coded_width`` x ``coded_height``
    frame first, so a 64x64 display can hide a 16384x16384 coded frame. Cap the
    larger of the two on each side; a coded size can only raise the size.
    ``cap`` is the area cap (MAX_PIXELS for a still, VIDEO_MAX_PIXELS for a
    video's streams). Returns the frame size it checked."""
    cap = MAX_PIXELS if cap is None else cap
    w = max(width, _coded_side(s.get("coded_width")))
    h = max(height, _coded_side(s.get("coded_height")))
    what = f"{w}x{h}" if (w, h) == (width, height) else f"{width}x{height} (coded {w}x{h})"
    if max(w, h) > MAX_SIDE:
        raise IngestReject("too_large_dimensions", f"{what} is larger than {MAX_SIDE}px")
    if w * h > cap:
        raise IngestReject("too_large_dimensions",
                           f"{what} is more than {cap / 1_000_000:g} megapixels")
    return w, h


def _check_every_picture(streams: Sequence[Mapping], cap: Optional[int] = None) -> None:
    """Hold EVERY video stream to the frame caps, not only the one the probe
    records (BR-D-001). ffmpeg decodes others: the thumbnail (no ``-map``)
    takes the video stream with the largest area, and the proxy's ``-map
    0:v:0`` takes the first video stream, cover art included. A small first
    stream must not vouch for a huge second one."""
    for s in streams:
        if s.get("codec_type") != "video":
            continue
        w, h = int(_num(s.get("width")) or 0), int(_num(s.get("height")) or 0)
        if w <= 0 or h <= 0:
            raise IngestReject("not_media", "a picture stream has no frame size")
        _check_frame(s, w, h, cap)


def interpret_probe(sniffed: str, data: Mapping) -> Probe:
    """Decide the final kind and type from what ffprobe found. Raises
    IngestReject when the streams do not make the file what it claims."""
    streams = [s for s in (data.get("streams") or []) if isinstance(s, Mapping)]
    fmt = data.get("format") if isinstance(data.get("format"), Mapping) else {}
    video = [s for s in streams if s.get("codec_type") == "video"
             and not (s.get("disposition") or {}).get("attached_pic")]
    audio = [s for s in streams if s.get("codec_type") == "audio"]
    duration = _num(fmt.get("duration"))
    kind = ALLOWED_MIME[sniffed]
    mime = sniffed

    if kind == "image":
        if not video:
            raise IngestReject("not_media", "no picture in the image file")
        v = video[0]
        width, height = int(_num(v.get("width")) or 0), int(_num(v.get("height")) or 0)
        if width <= 0 or height <= 0:
            raise IngestReject("not_media", "the image has no size")
        # Same area cap as the HEIC path: a small file can declare a huge
        # bitmap that the thumbnail step would decode in full (BR-C-001), on
        # the coded frame as well as the displayed one (BR-E-001).
        _check_frame(v, width, height)
        # The thumbnail (no ``-map``) decodes the largest video stream, so a
        # second, bigger stream in an image-sniffed file is held to the caps too.
        _check_every_picture(streams)
        return Probe("image", mime, width, height, None)

    # Containers that hold either: an mp4 / webm with sound only is audio.
    if kind == "video" and not video and audio:
        if sniffed == "video/mp4":
            kind, mime = "audio", "audio/mp4"
        elif sniffed == "video/webm":
            kind, mime = "audio", "audio/webm"
        else:
            raise IngestReject("no_video_stream", "the file has sound but no picture")
    if kind == "audio" and video:
        # An Ogg / MP4-audio file that really carries video: not on the list
        # as a video type (Ogg), or mislabelled — refuse rather than guess.
        raise IngestReject("type_mismatch", "the audio file carries video")

    if duration is None or duration <= 0:
        raise IngestReject("not_media", "the file has no length")
    if duration > MAX_DURATION_S:
        raise IngestReject("too_long", "longer than 24 hours")

    if kind == "video":
        if not video:
            raise IngestReject("no_video_stream", "no picture in the video file")
        v = video[0]
        width, height = int(_num(v.get("width")) or 0), int(_num(v.get("height")) or 0)
        if width <= 0 or height <= 0:
            raise IngestReject("not_media", "the video has no frame size")
        # The image branch's area cap (BR-C-001): the thumbnail and the proxy
        # each decode a full frame (BR-D-001), at its coded size (BR-E-001);
        # a video's cap is lower than a still's (BR-L-010).
        w, h = _check_frame(v, width, height, VIDEO_MAX_PIXELS)
        _check_every_picture(streams, VIDEO_MAX_PIXELS)
        # No packet read is no picture shown, whatever the sample table says
        # (an edit list can leave every sample out): the larger count below
        # is for budgeting, not for vouching that there is a picture.
        if frame_count(v) == 0 or _num(v.get("nb_read_packets")) == 0:
            raise IngestReject("not_media", "the video stream holds no pictures")
        # Every picture stream is budgeted, summed (BR-L-211): the proxy maps
        # v:0 and the thumbnail the largest picture, so the stream a step
        # decodes need not be the one recorded, and a sum bounds whichever it
        # is (and any step that maps more). One stream, the usual file, sums to
        # what it always was. Cover art is one picture, not a video.
        work, fps = 0.0, 0.0
        for s in video:
            sw, sh = _check_frame(s, int(_num(s.get("width")) or 0), int(_num(s.get("height")) or 0),
                                  VIDEO_MAX_PIXELS)
            # The header's rate, raised to the frames the stream really holds
            # per second of its length: an average read off a padded sample
            # table or a shortened header cannot shrink the budget. With no
            # count (a stand-in probe) the header's rate stays, as before.
            s_fps = max(frame_rate(s), measured_rate(s, fmt) or 0.0)
            work += decode_work(sw, sh, s_fps, duration)
            if s is v:
                fps = s_fps
        if work > DECODE_BUDGET_PX:
            what = f"{w}x{h} at {fps:g} fps" if len(video) == 1 else f"{len(video)} video streams"
            raise IngestReject("too_long", f"{what} for {duration:.0f} s is more than "
                                           f"the decode budget ({work:.3g} > {DECODE_BUDGET_PX:.0e} pixels)")
        return Probe("video", mime, width, height, round(duration, 3), work)

    if not audio:
        raise IngestReject("no_audio_stream", "no sound in the audio file")
    return Probe("audio", mime, None, None, round(duration, 3))


def parse_rate(v) -> Optional[float]:
    """``_rate`` for callers outside this module (the upscale's ceiling)."""
    return _rate(v)


def _rate(v) -> Optional[float]:
    """An ffprobe rate ("30000/1001", "25/1", "0/0") as a number, or None."""
    num, _, den = str(v or "").partition("/")
    a, b = _num(num), _num(den or "1")
    if a is None or b is None or b == 0:
        return None
    r = a / b
    return r if r > 0 else None


def frame_count(stream: Mapping) -> Optional[int]:
    """How many pictures a stream holds: the larger of the packets ffprobe
    counted (``-count_packets``, ``nb_read_packets``) and the container's
    sample count (``nb_frames``), whichever are known, else None. Neither
    alone: the demuxer drops the samples an MP4 edit list leaves out, so 8 s
    of 240 fps past a 2 s edit read 60 packets and 1980 samples, and the
    vendor is sent every sample (BR-L-211, round 3); a padded or fragmented
    header undercounts the other way. A counted 0 with no sample count is 0
    (an empty stream); a header 0 is unknown, because a fragmented MP4 writes
    0 with samples to come."""
    counts = []
    packets = _num(stream.get("nb_read_packets"))
    if packets is not None and packets >= 0:
        counts.append(int(packets))
    frames = _num(stream.get("nb_frames"))
    if frames is not None and frames > 0:
        counts.append(int(frames))
    return max(counts) if counts else None


def shortest_length(stream: Mapping, fmt: Mapping) -> Optional[float]:
    """The smaller positive of the file's and the stream's length: the one a
    frame count over it can only overstate. A file whose sound outlasts its
    picture keeps the picture's length."""
    lengths = [d for d in (_num(fmt.get("duration")), _num(stream.get("duration"))) if d is not None and d > 0]
    return min(lengths) if lengths else None


def measured_rate(stream: Mapping, fmt: Mapping, *, slack_frames: int = 0) -> Optional[float]:
    """Frames per second of the length a price or a budget is computed from:
    ``frame_count`` over the shorter of the two lengths, ``slack_frames``
    forgiven. None when either is unknown, never a guess (CLAUDE.md #5)."""
    frames, seconds = frame_count(stream), shortest_length(stream, fmt)
    if not frames or seconds is None:
        return None
    # Nothing left after the slack is not "0 fps", it is no measurement: cover
    # art (one packet) read 0.0 here, and 0.0 is under every ceiling.
    rate = (frames - slack_frames) / seconds
    return rate if rate > 0 else None


def counted_rate(stream: Mapping, fmt: Mapping, *, slack_frames: int = 0) -> Optional[float]:
    """The rate a per-frame bill is checked against (BR-L-211): the larger of
    the stream's average rate and ``measured_rate``. Neither alone holds: the
    average is read off a sample table the uploader can pad at the tail, and
    the length off headers the uploader can shorten, while the frame count is
    what the vendor bills. ``r_frame_rate`` is not a candidate: a phone's VFR
    clip reads avg 19 / r 30 for 76 frames in 4 s, and r would refuse it.
    None when the frames or the length are unknown."""
    measured = measured_rate(stream, fmt, slack_frames=slack_frames)
    if measured is None:
        return None
    return max(measured, _rate(stream.get("avg_frame_rate")) or 0.0)


def frame_rate(stream: Mapping) -> float:
    """The header's frame rate a decode budget starts from: the stream's
    average rate (for MP4 / MOV the sample count over the duration), else its
    base rate, else ASSUMED_FPS when neither is a plausible number. The budget
    then raises it to the frame count over the length (``measured_rate``)
    when the probe counted one, because an average can be padded down. An
    understated rate only shortens the file's own proxy time limit
    (``proxy_timeout_s``)."""
    for key in ("avg_frame_rate", "r_frame_rate"):
        r = _rate(stream.get(key))
        if r is not None and r <= MAX_PLAUSIBLE_FPS:
            return r
    return ASSUMED_FPS


def decode_work(width: int, height: int, fps: float, duration: float) -> float:
    """Pixels a full decode of a video meets: area x frame rate x duration."""
    return float(width) * float(height) * float(fps) * float(duration)


def proxy_timeout_s(info: "Probe", nbytes: int) -> float:
    """How long the proxy of this video may take: proportionate to the decode
    work its probe declared and to its size on disk, never more than
    PROXY_TIMEOUT_S (BR-L-010). A probe with no work recorded (a stand-in, an
    older caller) gets the ceiling, as before."""
    if info.work_px is None:
        return float(PROXY_TIMEOUT_S)
    work_s = float(info.work_px) / PROXY_PX_PER_S + max(0, int(nbytes)) / PROXY_BYTES_PER_S
    floor_s = PROXY_S_PER_S * float(info.duration or 0.0)
    return min(float(PROXY_TIMEOUT_S), PROXY_TIMEOUT_BASE_S + max(work_s, floor_s))


#: Containers a browser's recorder (MediaRecorder: the editor's voice-over) writes as a STREAM: the header goes
#: out before the length is known and is never rewritten, so ffprobe reports no duration at all for a perfectly
#: good recording (measured: a WebM/Opus written to a pipe probes with no ``format.duration``; the same sound
#: written to a seekable file has one). For these, and only when the file holds sound and no picture, the length
#: is MEASURED from the sound's own packet timestamps (:func:`measure_audio_length`) instead of refused.
STREAMED_AUDIO_MIMES = frozenset({"video/webm", "audio/webm", "audio/ogg", "video/mp4", "audio/mp4"})


def needs_measured_length(sniffed: str, data: Mapping) -> bool:
    """A sound-only file of a streamed container whose header carries no length. A VIDEO without a length is
    never measured here: its decode budget is computed from the header's length, and stays refused."""
    if sniffed not in STREAMED_AUDIO_MIMES:
        return False
    fmt = data.get("format") if isinstance(data.get("format"), Mapping) else {}
    duration = _num(fmt.get("duration"))
    if duration is not None and duration > 0:
        return False
    streams = [s for s in (data.get("streams") or []) if isinstance(s, Mapping)]
    if any(s.get("codec_type") == "video" and not (s.get("disposition") or {}).get("attached_pic") for s in streams):
        return False
    return any(s.get("codec_type") == "audio" for s in streams)


def packet_command(exe: str, path: Path, mime: str) -> List[str]:
    """The first sound stream's packet times, one ``pts,duration`` line each; demuxer forced, files only."""
    return [exe, "-v", "error", "-protocol_whitelist", "file", "-f", DEMUXER[mime], "-select_streams", "a:0",
            "-show_entries", "packet=pts_time,duration_time", "-of", "csv=p=0", str(path)]


def measure_audio_length(exe: str, path: Path, mime: str, *, timeout_s: float = PROBE_TIMEOUT_S) -> Optional[float]:
    """The end of the last sound packet, in seconds, or None when there is none to read. The packet list is read
    line by line and only the furthest end is kept, so a file of millions of tiny packets costs time (bounded by
    ``timeout_s``, then the probe is killed) and never memory. Nothing is decoded."""
    try:
        proc = subprocess.Popen(packet_command(exe, path, mime), stdout=subprocess.PIPE,
                                stderr=subprocess.DEVNULL, stdin=subprocess.DEVNULL)
    except OSError:
        raise IngestReject("probe_failed", "ffprobe could not be started") from None
    timer = threading.Timer(timeout_s, proc.kill)
    timer.start()
    end: Optional[float] = None
    try:
        assert proc.stdout is not None
        for raw in proc.stdout:
            parts = raw.decode("ascii", "replace").strip().split(",")
            pts = _num(parts[0]) if parts and parts[0] not in ("", "N/A") else None
            if pts is None or pts < 0:
                continue
            dur = _num(parts[1]) if len(parts) > 1 and parts[1] not in ("", "N/A") else None
            stop = pts + (dur if dur is not None and dur > 0 else 0.0)
            if end is None or stop > end:
                end = stop
        code = proc.wait()
    finally:
        timed_out = not timer.is_alive()
        timer.cancel()
        if proc.poll() is None:
            proc.kill()
            proc.wait()
    if timed_out:
        raise IngestReject("probe_failed", "ffprobe took too long")
    if code != 0:
        raise IngestReject("not_media", "ffprobe could not read the file's sound")
    return end if end is not None and end > 0 else None


def with_measured_length(data: Mapping, seconds: Optional[float]) -> dict:
    """ffprobe's answer with the measured length in place of the missing one (None leaves it missing, which
    interpret_probe refuses as a file with no length)."""
    out = dict(data)
    fmt = dict(data.get("format")) if isinstance(data.get("format"), Mapping) else {}
    if seconds is not None:
        fmt["duration"] = f"{seconds:.6f}"
    out["format"] = fmt
    return out


def run_probe(exe: str, path: Path, sniffed: str, *, timeout_s: float = PROBE_TIMEOUT_S,
              measurer: Optional[Callable[..., Optional[float]]] = None) -> Probe:
    try:
        proc = subprocess.run(probe_command(exe, path, sniffed), capture_output=True, timeout=timeout_s)
    except subprocess.TimeoutExpired:
        raise IngestReject("probe_failed", "ffprobe took too long") from None
    if proc.returncode != 0:
        raise IngestReject("not_media", "ffprobe could not read the file")
    try:
        data = json.loads(proc.stdout.decode("utf-8", "replace") or "{}")
    except ValueError:
        raise IngestReject("probe_failed", "ffprobe answered something unreadable") from None
    data = data if isinstance(data, dict) else {}
    if needs_measured_length(sniffed, data):
        measure = measurer or measure_audio_length
        data = with_measured_length(data, measure(exe, path, sniffed, timeout_s=timeout_s))
    return interpret_probe(sniffed, data)


def check_caption(path: Path) -> None:
    """A caption file is UTF-8 text, small, with at least one cue."""
    size = path.stat().st_size
    if size > CAPTION_MAX_BYTES:
        raise IngestReject("too_large", "caption files are at most 2 MB")
    raw = path.read_bytes()
    if b"\x00" in raw:
        raise IngestReject("not_media", "the caption file is not text")
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError:
        raise IngestReject("not_media", "the caption file is not UTF-8 text") from None
    if "-->" not in text:
        raise IngestReject("not_media", "the caption file has no cues")


# ── derived files ────────────────────────────────────────────────────────────


def _scale_long_side(limit: int) -> str:
    return (f"scale='if(gte(iw,ih),min({limit},iw),-2)':'if(gte(iw,ih),-2,min({limit},ih))'")


def _scale_short_side(limit: int) -> str:
    return (f"scale='if(gte(iw,ih),-2,min({limit},iw))':'if(gte(iw,ih),min({limit},ih),-2)'")


def decoder_max_pixels(mime: str) -> int:
    """The decoder's frame cap for this type: VIDEO_MAX_PIXELS for a video,
    MAX_PIXELS for a still, each with the decoder's row padding added
    (render_spec.decoder_max_pixels, BR-L-009) so that a frame the upload
    check accepted is never refused by the decoder."""
    cap = VIDEO_MAX_PIXELS if ALLOWED_MIME.get(mime) == "video" else MAX_PIXELS
    return render_spec.decoder_max_pixels(cap, MAX_SIDE)


def decoder_cap(mime: str) -> List[str]:
    """Input options for the decoder of one member file: refuse any frame
    above the cap (BR-L-004; H.264, HEVC, VP9 and AV1 can switch to a bigger
    frame at any later keyframe, which only the decoder meets), and two
    decoder threads (BR-L-007, BR-L-010). Goes right before each ``-i``
    (input options apply to the next input only). A refused frame fails the
    run: ``run_tool`` reads ffmpeg's stderr (ffmpeg_limits.REFUSAL_MARKERS);
    ``-xerror`` is not used, it also refused damaged but playable files
    (BR-L-008)."""
    return ["-max_pixels", str(decoder_max_pixels(mime)), *ffmpeg_limits.decode_thread_options()]


def thumbnail_command(exe: str, src: Path, dst: Path, mime: str, duration: Optional[float]) -> List[str]:
    argv = [exe, "-hide_banner", "-nostdin", "-y", "-loglevel", "error", *ffmpeg_limits.thread_options(),
            "-protocol_whitelist", "file"]
    if ALLOWED_MIME.get(mime) == "video" and duration:
        argv += ["-ss", f"{min(1.0, duration / 10):.3f}"]
    return argv + ["-f", DEMUXER[mime], *decoder_cap(mime), "-i", str(src), "-frames:v", "1",
                   "-vf", _scale_long_side(THUMB_SIDE), "-q:v", "4",
                   *ffmpeg_limits.encode_thread_options(ffmpeg_limits.DECODE_THREADS), "-f", "image2", str(dst)]


def proxy_command(exe: str, src: Path, dst: Path, mime: str,
                  maxrate_kbps: Optional[int] = None) -> List[str]:
    # The encoder's threads are pinned too (output -threads): left automatic,
    # their count, and so the address space, grows with the host's cores.
    # ``maxrate_kbps`` adds a VBV cap under the crf: crf 28 is constant
    # quality, so the proxy's size follows the footage, and a 10-minute film
    # of real AI clips gave 49.37 MB against the 50 MB a Supabase object may
    # be (docs/studio/S4_GAPS.md G2). A caller that must fit a ceiling passes
    # the rate that fits it; crf still governs below the cap. Absent, the
    # command is exactly what every other caller always got. The bound it
    # buys: video <= maxrate x T + bufsize (one buffer, spent at most once).
    # A non-positive or non-integer cap is refused, not passed: x264 reads
    # "-maxrate 0k" as no cap at all, which would be a silent uncapped copy.
    if maxrate_kbps is not None and (isinstance(maxrate_kbps, bool) or not isinstance(maxrate_kbps, int)
                                     or maxrate_kbps <= 0):
        raise ValueError("a proxy cap is a positive whole number of kb/s")
    vbv = ([] if maxrate_kbps is None
           else ["-maxrate", f"{maxrate_kbps}k", "-bufsize", f"{2 * maxrate_kbps}k"])
    return [exe, "-hide_banner", "-nostdin", "-y", "-loglevel", "error", *ffmpeg_limits.thread_options(),
            "-protocol_whitelist", "file",
            "-f", DEMUXER[mime], *decoder_cap(mime), "-i", str(src),
            "-map", "0:v:0", "-map", "0:a:0?",
            "-vf", _scale_short_side(PROXY_SHORT_SIDE),
            "-c:v", "libx264", "-preset", "veryfast", "-crf", "28", *vbv, "-pix_fmt", "yuv420p",
            *ffmpeg_limits.encode_thread_options(ffmpeg_limits.DECODE_THREADS),
            "-c:a", "aac", "-b:a", "96k", "-movflags", "+faststart", "-f", "mp4", str(dst)]


#: What ``run_tool`` returns for a run stopped at a refused frame (ffmpeg
#: itself would have exited 0 with a short or empty output), or for a decode
#: that needed more memory than its declared frame allows.
REFUSED_EXIT = 254
#: The most memory (peak RSS) a decode of a frame of N pixels may need:
#: RSS_BASE_BYTES + RSS_PER_PIXEL x N. 160 bytes a pixel is a 16-bit 4:4:4
#: frame (6 bytes) times 16 reference frames plus the frames in flight, with
#: room to spare; the base is ffmpeg, the 480p encoder and the sound, with
#: room for a recording whose size changes on the way (measured with the
#: starting process's own memory counted in, see ffmpeg_limits: 98 MB for a
#: 720p proxy, 136 MB for a 64x64 clip; the decoder alone needs about 20 MB for
#: that clip). It is only a cheap early refusal
#: for a SMALL declared frame that decoded big (Lens's crop-window file
#: declares 64x64 and peaked at 1787 MB, BR-L-007); the guarantee is the
#: address-space limit. A child reaches about 1.8 GB RSS under it, so from a
#: declared frame of about 7-8 MP up (ordinary 4K included) this check can
#: no longer refuse anything (Lens round 6, BR-L-015).
RSS_BASE_BYTES = 512 * 1024 ** 2
RSS_PER_PIXEL = 160


def expected_rss_bytes(frame_px: Optional[float]) -> Optional[int]:
    if not frame_px or frame_px <= 0:
        return None
    return int(RSS_BASE_BYTES + RSS_PER_PIXEL * float(frame_px))


def run_tool(argv: Sequence[str], heartbeat: Callable[[], None], *, timeout_s: float,
             beat_s: float = HEARTBEAT_S, frame_px: Optional[float] = None) -> int:
    """Run ffmpeg under ffmpeg_limits (an address-space limit, two threads),
    beating the ticket's heartbeat while it works. Returns its exit status,
    or REFUSED_EXIT when the decoder refused a frame (for its size, or for
    want of memory under the limit) or, given the probed ``frame_px``, used
    more memory than such a frame can need (``expected_rss_bytes``); raises
    IngestReject('timeout') past ``timeout_s``. Callers treat any non-zero
    status as ``decode_failed``."""
    out = ffmpeg_limits.run(argv, timeout_s=timeout_s, heartbeat=heartbeat, beat_s=beat_s)
    if out.timed_out:
        raise IngestReject("timeout", "processing the file took too long")
    if out.refused:
        logger.info("ffmpeg refused a frame (over the size cap, or out of memory under the limit)")
        return REFUSED_EXIT
    bound = expected_rss_bytes(frame_px)
    if bound is not None and out.peak_rss_bytes > bound:
        logger.info("ffmpeg needed %d MB for a %.0f px frame (at most %d MB): a bigger frame than declared",
                    out.peak_rss_bytes // 1048576, float(frame_px or 0), bound // 1048576)
        return REFUSED_EXIT
    return int(out.returncode if out.returncode is not None else -1)


def frame_px(info: "Probe") -> Optional[float]:
    """The probed frame area a decode of this file may count on."""
    if info.width and info.height:
        return float(info.width) * float(info.height)
    return None


# ── HEIC decoding: a child process with limits ───────────────────────────────

_HEIC_CHILD = Path(__file__).with_name("heic_decode.py")
_HEIC_REASONS = {"too_large_dimensions", "decode_failed"}
HEIC_UNAVAILABLE_DETAIL = "heic decoding is not available on this server"
_heic_checked: Optional[bool] = None


def heic_available() -> bool:
    """pillow-heif imports here. Checked once; the worker logs a warning at
    startup when it does not and keeps serving everything else."""
    global _heic_checked
    if _heic_checked is None:
        try:
            importlib.import_module("pillow_heif")
            importlib.import_module("PIL.Image")
            _heic_checked = True
        except Exception as e:
            logger.warning("pillow-heif is not importable (%s)", type(e).__name__)
            _heic_checked = False
    return _heic_checked


def decode_heic(src: Path, out_dir: Path, heartbeat: Callable[[], None], *,
                timeout_s: float = HEIC_DECODE_TIMEOUT_S, beat_s: float = HEARTBEAT_S,
                mem_bytes: int = HEIC_DECODE_MEM_BYTES, cpu_s: int = HEIC_DECODE_CPU_S) -> Tuple[int, int]:
    """Decode a HEIC / HEIF into ``display.jpg`` and ``thumb.jpg`` inside
    ``out_dir`` and return the oriented (width, height). Runs
    modules/heic_decode.py as a child process: argv only (no shell), a near
    empty environment (the service key stays here), its own session so a
    timeout kills it whole, and limits it sets on itself before it opens the
    file. Raises IngestReject; never returns a result for a failed or
    over-limit decode."""
    argv = [sys.executable, "-I", str(_HEIC_CHILD), str(src), str(out_dir), str(int(mem_bytes)), str(int(cpu_s))]
    env = {"PATH": os.environ.get("PATH", "/usr/bin:/bin"), "LANG": "C.UTF-8", "OMP_NUM_THREADS": "2",
           "PYTHONDONTWRITEBYTECODE": "1",
           "MALLOC_ARENA_MAX": "2"}
    try:
        proc = subprocess.Popen(argv, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                env=env, cwd=str(out_dir), close_fds=True, start_new_session=True)
    except OSError as e:
        raise IngestReject("decode_failed", f"the decoder could not start ({type(e).__name__})") from None
    started = time.monotonic()
    while True:
        try:
            code = proc.wait(timeout=beat_s)
            break
        except subprocess.TimeoutExpired:
            if time.monotonic() - started > timeout_s:
                _kill_group(proc)
                raise IngestReject("timeout", "decoding the picture took too long") from None
            try:
                heartbeat()
            except Exception:
                pass
    try:
        raw = (proc.stdout.read(4096) if proc.stdout else b"") or b""
    finally:
        if proc.stdout:
            proc.stdout.close()
    answer: Mapping = {}
    for line in reversed(raw.decode("utf-8", "replace").splitlines()):
        try:
            data = json.loads(line)
        except ValueError:
            continue
        if isinstance(data, dict):
            answer = data
            break
    if answer.get("ok") is True and code == 0:
        w, h = answer.get("width"), answer.get("height")
        if not (isinstance(w, int) and isinstance(h, int) and 1 <= w <= MAX_SIDE and 1 <= h <= MAX_SIDE
                and w * h <= MAX_PIXELS):
            raise IngestReject("decode_failed", "the decoder reported an impossible size")
        for name in ("display.jpg", "thumb.jpg"):
            f = Path(out_dir) / name
            if f.is_symlink() or not f.is_file() or f.stat().st_size <= 0:
                raise IngestReject("decode_failed", "the picture could not be decoded")
            with open(f, "rb") as fh:
                if fh.read(3) != b"\xff\xd8\xff":
                    raise IngestReject("decode_failed", "the picture could not be decoded")
        return w, h
    reason = answer.get("reason")
    if reason == "unavailable":
        raise IngestReject("heic_unavailable", HEIC_UNAVAILABLE_DETAIL)
    if reason in _HEIC_REASONS:
        raise IngestReject(str(reason), str(answer.get("detail") or ""))
    if code < 0:  # killed by a signal: the CPU or memory limit, or a crash
        raise IngestReject("decode_failed", "the decoder was stopped (a resource limit or a crash)")
    raise IngestReject("decode_failed", "the picture could not be decoded")


def _kill_group(proc: "subprocess.Popen") -> None:
    try:
        os.killpg(proc.pid, 9)
    except (ProcessLookupError, PermissionError, OSError):
        proc.kill()
    try:
        proc.wait(timeout=10)
    except subprocess.TimeoutExpired:
        pass
    if proc.stdout:
        proc.stdout.close()


def copy_and_hash(src: Path, dst: Path, limit: int) -> Tuple[int, str]:
    """Copy src to dst (created exclusively) while hashing what is written.
    Refuses past ``limit`` bytes: the file on disk is measured, not trusted."""
    h = hashlib.sha256()
    n = 0
    with open(src, "rb") as fin, open(dst, "xb") as fout:
        while True:
            chunk = fin.read(COPY_CHUNK)
            if not chunk:
                break
            n += len(chunk)
            if n > limit:
                raise IngestReject("too_large", "the file is larger than the upload declared")
            h.update(chunk)
            fout.write(chunk)
    return n, h.hexdigest()


# ── Supabase (service key) ───────────────────────────────────────────────────


def _bounded_int(text: str):
    """``json.loads(parse_int=...)``: an integer past ``_MAX_INT_DIGITS`` digits becomes a
    float (infinity), which no timeline field accepts, instead of an error."""
    return int(text) if len(text) <= _MAX_INT_DIGITS else float(text)


#: Python 3.11 refuses to turn more than 4300 digits into an int (ValueError), and so
#: fails to parse a whole response that holds one. A claimed export's document is stored
#: JSON a person's browser cannot make (JavaScript has no such number), but a row written
#: any other way can hold it, and the export would be claimed and then never worked on.
_MAX_INT_DIGITS = 1000


def _response_json(r, name: str):
    try:
        return r.json()
    except ValueError:
        pass
    try:
        return json.loads(r.text, parse_int=_bounded_int)
    except ValueError:
        raise MediaStoreUnavailable(name, "unreadable_response") from None


#: reason code -> what to do about it. Codes, not HTTP statuses: 401 (a wrong key) and 429 (a rate limit)
#: need opposite responses (CLAUDE.md rule 6).
_STORE_REMEDIES = {
    "unreachable": "check SUPABASE_URL and that the database host is reachable from this worker",
    "timeout": "the database did not answer in time; it is retried on the next poll, check Supabase status",
    "invalid_service_key": "the service key was refused; check SUPABASE_SERVICE_KEY on the worker",
    # 403 is not always the key: a security-definer function's own permission check (42501) answers 403 too.
    "forbidden": "the database refused this call; check SUPABASE_SERVICE_KEY on the worker, then the function's grants",
    "rate_limited": "Supabase is throttling this worker; wait, the next poll retries",
    "server_error": "Supabase failed on its side; check its status page, the next poll retries",
    # Not one migration's name: _rpc serves 0038's upload functions and 0054's export functions alike.
    "http_error": "the database refused the request; check that the applied migrations match this worker's version",
    "unreadable_response": "the database answered something that is not JSON; check SUPABASE_URL points at the REST API",
    "request_failed": "the request could not be made; check the worker's network and SUPABASE_URL",
}


class MediaStoreError(RuntimeError):
    """A MediaStore call failed. ``code`` is a short reason, ``remedy`` the fix. Never raised itself: it is either
    :class:`MediaStoreUnavailable` (no answer, nothing decided: retry) or :class:`MediaStoreRefused` (the database
    answered no: fail now). Still a RuntimeError, which the service loop treats as 'queue unavailable'. The message
    holds the function name, the code and the remedy: never the URL (it can carry a project id), a header or a payload."""

    def __init__(self, name: str, code: str, status: Optional[int] = None):
        self.name, self.code, self.status = name, code, status
        self.remedy = _STORE_REMEDIES.get(code, _STORE_REMEDIES["request_failed"])
        extra = f" (HTTP {status})" if status is not None else ""
        super().__init__(f"{name}: {code}{extra}: {self.remedy}")


class MediaStoreUnavailable(MediaStoreError, StoreUnavailable):
    """Timeout, unreachable, 5xx, 429, an unreadable answer: the call may or may not have landed and nothing is
    decided, so it is a StoreUnavailable and every caller leaves the job for a retry. A lost register_asset answer
    must stay here: film assembly reuses the registered master on the next claim instead of recording a failure
    (Sentinel R1)."""


class MediaStoreRefused(MediaStoreError):
    """A 4xx other than 404 and 429: a refused key, a refused or invalid call. A decision, deliberately NOT a
    StoreUnavailable: a retry gets the same answer, and treating it as an outage delays the failure and loses its
    reason (CLAUDE.md rule 6)."""


def _http_failure(name: str, status: Optional[int]) -> MediaStoreError:
    if status == 401:
        return MediaStoreRefused(name, "invalid_service_key", status)
    if status == 403:
        return MediaStoreRefused(name, "forbidden", status)
    if status == 429:
        return MediaStoreUnavailable(name, "rate_limited", status)
    if status is not None and 400 <= status < 500:
        return MediaStoreRefused(name, "http_error", status)
    if status is not None and status >= 500:
        return MediaStoreUnavailable(name, "server_error", status)
    # A 3xx (PostgREST never redirects an RPC: SUPABASE_URL points elsewhere) or no status at all: no decision was read.
    return MediaStoreUnavailable(name, "unreadable_response", status)


class MediaStore:
    """media_uploads / media_assets over Supabase REST, through 0038's functions."""

    def __init__(self, url: str, service_key: str, *, session=None, timeout: float = 30.0):
        self.url = (url or "").rstrip("/")
        self._key = service_key or ""
        self._http = session
        self._timeout = timeout

    def http(self):
        if self._http is None:
            import requests  # noqa: PLC0415

            self._http = requests.Session()
        return self._http

    def _h(self, extra: Optional[dict] = None) -> dict:
        h = {"apikey": self._key, "Authorization": f"Bearer {self._key}"}
        if extra:
            h.update(extra)
        return h

    def _rpc(self, name: str, payload: dict):
        import requests  # noqa: PLC0415

        try:
            r = self.http().post(f"{self.url}/rest/v1/rpc/{name}", json=payload,
                                 headers=self._h({"Content-Type": "application/json"}), timeout=self._timeout)
        except requests.exceptions.Timeout:
            raise MediaStoreUnavailable(name, "timeout") from None  # from None: requests' text can hold the full URL
        except requests.exceptions.ConnectionError:
            raise MediaStoreUnavailable(name, "unreachable") from None
        except requests.exceptions.HTTPError as e:
            raise _http_failure(name, getattr(getattr(e, "response", None), "status_code", None)) from None
        except requests.exceptions.RequestException:
            raise MediaStoreUnavailable(name, "request_failed") from None
        if r.status_code == 404:
            return None  # 0038 not applied: nothing to do
        if r.status_code >= 300:
            raise _http_failure(name, r.status_code)
        return _response_json(r, name)

    def claim(self, worker_id: str) -> Optional[dict]:
        rows = self._rpc("claim_media_upload", {"p_worker": worker_id})
        if isinstance(rows, dict):
            rows = [rows]
        return rows[0] if rows else None

    def reject(self, ticket_id: str, worker_id: str, reason: str, detail: Optional[str]) -> None:
        self._rpc("reject_media_upload", {"p_ticket": ticket_id, "p_worker": worker_id,
                                          "p_reason": reason, "p_error": detail})

    def heartbeat(self, ticket_id: str, worker_id: str) -> None:
        now = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
        self.http().patch(f"{self.url}/rest/v1/media_uploads",
                          params={"id": f"eq.{canonical_id(ticket_id)}", "worker_id": f"eq.{worker_id}"},
                          json={"heartbeat_at": now, "updated_at": now},
                          headers=self._h({"Content-Type": "application/json", "Prefer": "return=minimal"}),
                          timeout=self._timeout)

    def register(self, **kw) -> Optional[dict]:
        return self._rpc("register_asset", {f"p_{k}": v for k, v in kw.items()})

    def purge_candidates(self, limit: int = 50) -> List[dict]:
        rows = self._rpc("claim_media_purge", {"p_limit": int(limit)})
        return list(rows or [])

    def mark_purged(self, asset_id: str) -> None:
        self._rpc("mark_asset_purged", {"p_asset": canonical_id(asset_id)})

    # ── editor exports (migration 0054) ──────────────────────────────────────

    def claim_export(self, worker_id: str) -> Optional[dict]:
        rows = self._rpc("claim_editor_export", {"p_worker": worker_id})
        if isinstance(rows, dict):
            rows = [rows]
        return rows[0] if rows else None

    def export_assets(self, export_id: str) -> List[dict]:
        rows = self._rpc("editor_export_assets", {"p_export": canonical_id(export_id)})
        return list(rows or [])

    def export_heartbeat(self, export_id: str, worker_id: str) -> bool:
        return bool(self._rpc("editor_export_heartbeat",
                              {"p_export": canonical_id(export_id), "p_worker": worker_id}))

    def finish_export(self, export_id: str, worker_id: str, asset_id: Optional[str],
                      reason: Optional[str]) -> Optional[str]:
        return self._rpc("finish_editor_export", {
            "p_export": canonical_id(export_id), "p_worker": worker_id,
            "p_asset": canonical_id(asset_id) if asset_id else None, "p_reason": reason})


# ── one ticket ───────────────────────────────────────────────────────────────


@dataclass(frozen=True)
class Tools:
    ffprobe: str
    ffmpeg: str


def find_tools() -> Optional[Tools]:
    probe_exe, ffmpeg_exe = shutil.which("ffprobe"), shutil.which("ffmpeg")
    if not probe_exe or not ffmpeg_exe:
        return None
    return Tools(probe_exe, ffmpeg_exe)


def ingest(ticket: Mapping, *, store: MediaStore, staging_root: Path, media_root: Path, worker_id: str,
           tools: Tools, new_id: Callable[[], str] = lambda: str(uuid.uuid4()),
           runner: Callable[..., int] = run_tool, prober: Callable[..., Probe] = run_probe,
           decoder: Callable[..., Tuple[int, int]] = decode_heic) -> dict:
    """Turn one claimed ticket into files under media/ and a registered row.
    Returns register_asset's answer. Raises IngestReject with a reason word on
    anything the person should be told; any other exception is a worker error.
    The staged file is left in place — the caller deletes it once the ticket
    is settled either way."""
    tid = canonical_id(ticket.get("id"))
    declared_bytes = int(ticket.get("declared_bytes") or 0)
    declared_mime = str(ticket.get("declared_mime") or "")
    name = str(ticket.get("original_name") or "")

    staged = staged_path(staging_root, tid)
    if not staged.is_file() or staged.is_symlink():
        raise IngestReject("file_missing", "the uploaded file is not on the server")
    size = staged.stat().st_size
    if size <= 0:
        raise IngestReject("empty")
    if declared_bytes <= 0 or size > declared_bytes:
        raise IngestReject("too_large", "the file is larger than the upload declared")

    with open(staged, "rb") as f:
        head = f.read(4096)
    sniffed = sniff(head)
    if sniffed is None:
        raise IngestReject("unsupported_type", "the content is not an accepted image, video, audio or caption file")
    check_declared(sniffed, declared_mime, name)

    if ALLOWED_MIME[sniffed] == "caption":
        check_caption(staged)
        info = Probe("caption", sniffed, None, None, None)
    elif sniffed in HEIF_MIMES:
        # No ffprobe for HEIF: the brand was read from the head, the container
        # must hold a picture, and the decode below (size from the header
        # first) is the arbiter. Never stored without it.
        if not heic_available():
            raise IngestReject("heic_unavailable", HEIC_UNAVAILABLE_DETAIL)
        if not heif_has_image_item(staged):
            raise IngestReject("not_media", "the HEIF container holds no still picture")
        info = Probe("image", sniffed, None, None, None)
    else:
        info = prober(tools.ffprobe, staged, sniffed)
        # Declared as sound, found to carry a picture: not what was asked for.
        if ALLOWED_MIME.get(declared_mime) == "audio" and info.kind != "audio":
            raise IngestReject("type_mismatch", "the audio file carries video")

    aid = canonical_id(new_id())
    final = asset_dir(media_root, aid)
    work = final.with_name(f".{aid}.part")
    work.parent.mkdir(parents=True, exist_ok=True)
    os.chmod(work.parent, 0o755)
    shutil.rmtree(work, ignore_errors=True)
    work.mkdir(mode=0o755)
    beat = lambda: store.heartbeat(tid, worker_id)  # noqa: E731
    try:
        nbytes, digest = copy_and_hash(staged, work / VARIANT_FILES["original"], declared_bytes)
        variants: List[str] = []
        if sniffed in HEIF_MIMES:
            w, h = decoder(work / VARIANT_FILES["original"], work, beat)
            info = Probe("image", info.mime, w, h, None)
            variants += ["thumb", "display"]
        elif info.kind in ("image", "video"):
            thumb = work / VARIANT_FILES["thumb"]
            code = runner(thumbnail_command(tools.ffmpeg, work / "original", thumb, info.mime, info.duration),
                          beat, timeout_s=THUMB_TIMEOUT_S, frame_px=frame_px(info))
            if code != 0 or not thumb.is_file() or thumb.stat().st_size <= 0:
                raise IngestReject("decode_failed", "the picture could not be decoded")
            variants.append("thumb")
        if info.kind == "video":
            proxy = work / VARIANT_FILES["proxy"]
            code = runner(proxy_command(tools.ffmpeg, work / "original", proxy, info.mime), beat,
                          timeout_s=proxy_timeout_s(info, nbytes), frame_px=frame_px(info))
            if code != 0 or not proxy.is_file() or proxy.stat().st_size <= 0:
                raise IngestReject("decode_failed", "the video could not be decoded")
            variants.append("proxy")
        derived = 0
        for f in work.iterdir():
            # The web container reads these as another user (read-only mount).
            os.chmod(f, 0o644)
            if f.name != VARIANT_FILES["original"]:
                derived += f.stat().st_size
        os.replace(work, final)
    except BaseException:
        shutil.rmtree(work, ignore_errors=True)
        raise

    try:
        # No org and no folder: both come from the ticket inside register_asset
        # (0038, 0051), never from what a claimed row happened to carry.
        out = store.register(
            asset_id=aid, org=None, kind=info.kind, mime=info.mime, bytes=nbytes, sha256=digest,
            source="upload", width=info.width, height=info.height, duration_s=info.duration,
            provenance={"rights": "uploaded_by_member", "upload_id": tid, "sniffed_mime": info.mime},
            derived_bytes=derived, variants=variants, upload_id=tid,
        )
    except MediaStoreRefused:
        # The database answered no: not an outage, so it must not become a StoreUnavailable that is retried forever
        # with its code and remedy lost (CLAUDE.md rule 6). process_ticket rejects the ticket and names the fix.
        shutil.rmtree(final, ignore_errors=True)
        raise
    except Exception as e:
        shutil.rmtree(final, ignore_errors=True)
        raise StoreUnavailable(type(e).__name__) from e
    except BaseException:
        shutil.rmtree(final, ignore_errors=True)
        raise
    if not out:
        shutil.rmtree(final, ignore_errors=True)
        raise StoreUnavailable("register_asset is not available")
    if out.get("reused") and out.get("id") != aid:
        # A retry after an earlier attempt registered: keep that one.
        shutil.rmtree(final, ignore_errors=True)
    return out


def process_ticket(ticket: Mapping, *, store: MediaStore, staging_root: Path, media_root: Path,
                   worker_id: str, tools: Tools, **kw) -> str:
    """Carry one claimed ticket to ingested | rejected. Never raises."""
    try:
        tid = canonical_id(ticket.get("id"))
    except ValueError:
        logger.warning("media upload with a malformed id skipped")
        return "skipped"
    outcome = "failed"
    try:
        out = ingest(ticket, store=store, staging_root=staging_root, media_root=media_root,
                     worker_id=worker_id, tools=tools, **kw)
        logger.info("media upload %s: ingested as %s (%s)", tid, out.get("id"), _placed(out))
        outcome = "ingested"
    except StoreUnavailable as e:
        # Nothing is decided: keep the staged file for the retry.
        logger.warning("media upload %s: could not be recorded (%s); left for a retry", tid, e)
        return "retry"
    except MediaStoreRefused as e:
        # A retry gets the same answer. The reason stays the generic one the dashboard already words; the detail names
        # the code and the fix (env var names only, never a value). With a refused key the rejection itself may be
        # refused too: then nothing is recorded and the staged file is kept, so the member's upload is not lost to a
        # configuration error; the stale sweep hands the ticket back once the key is fixed. Neither case is a "retry".
        logger.error("media upload %s: register_asset refused (%s): %s", tid, e.code, e.remedy)
        if not _reject(store, tid, worker_id, "worker_error", f"{e.code}: {e.remedy}"):
            return "refused"
        outcome = "rejected"
    except IngestReject as stop:
        _reject(store, tid, worker_id, stop.reason, stop.detail or None)
        logger.info("media upload %s: rejected (%s)", tid, stop.reason)
        outcome = "rejected"
    except Exception as e:  # unforeseen: the type only
        _reject(store, tid, worker_id, "worker_error", f"worker error ({type(e).__name__})")
        logger.warning("media upload %s: rejected (%s)", tid, type(e).__name__)
        outcome = "rejected"
    try:
        staged_path(staging_root, tid).unlink(missing_ok=True)
    except OSError:
        pass
    return outcome


def _placed(out: Mapping) -> str:
    """Where register_asset put the file, for the log: the folder id it
    answered, or All files. Before 0051 the answer has no folder at all, and
    the log says so rather than guessing All files."""
    if "folder_id" not in out:
        return "folder not reported"
    try:
        return f"in folder {canonical_id(out['folder_id'])}" if out["folder_id"] else "in All files"
    except ValueError:
        return "folder not reported"


def _reject(store: MediaStore, tid: str, worker_id: str, reason: str, detail: Optional[str]) -> bool:
    """True when the rejection was recorded."""
    try:
        store.reject(tid, worker_id, reason, detail)
        return True
    except Exception as e:
        logger.warning("media upload %s: could not record the rejection (%s)", tid, type(e).__name__)
        return False


# ── housekeeping ─────────────────────────────────────────────────────────────


def gc_staging(staging_root: Path, *, max_age_s: float = STAGING_MAX_AGE_S, now: Optional[float] = None) -> int:
    """Delete staged files no ticket can still want. Returns how many."""
    d = Path(staging_root)
    if not d.is_dir():
        return 0
    now = time.time() if now is None else now
    n = 0
    for f in d.iterdir():
        try:
            if f.is_symlink() or not f.is_file():
                continue
            if now - f.stat().st_mtime > max_age_s:
                f.unlink()
                n += 1
        except OSError:
            pass
    return n


def purge_deleted(store: MediaStore, media_root: Path, *, limit: int = 50) -> int:
    """Remove the files of soft-deleted assets, then give their bytes back."""
    n = 0
    for row in store.purge_candidates(limit):
        try:
            aid = canonical_id(row.get("id"))
        except ValueError:
            continue
        # The database's storage_key must be the one the id gives; if it is
        # not, nothing is deleted — a path is never taken from a row.
        if row.get("storage_key") not in (None, storage_key(aid)):
            logger.warning("asset %s: storage_key does not match its id; not purged", aid)
            continue
        target = asset_dir(media_root, aid)
        try:
            if target.is_symlink():
                target.unlink()
            elif target.exists():
                shutil.rmtree(target)
            store.mark_purged(aid)
            n += 1
        except Exception as e:
            logger.warning("asset %s: purge failed (%s)", aid, type(e).__name__)
    return n


# ── the creative worker's side (migration 0046) ──────────────────────────────

#: Image types a provider takes as an input, and the file suffix the adapters
#: read the type from. A HEIC / HEIF photo is read from its JPEG display copy.
SOURCE_SUFFIX: Dict[str, str] = {"image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp"}
SOURCE_MAX_BYTES = 64 * 1024 * 1024
#: Recordings a voice tool starts from (0050): audio or video, copied whole.
#: Only ever read when the caller asks for a recording (``media=True``) — a
#: picture tool or a style reference never receives one.
MEDIA_SOURCE_SUFFIX: Dict[str, str] = {
    "audio/mpeg": ".mp3", "audio/mp4": ".m4a", "audio/wav": ".wav", "audio/ogg": ".ogg",
    "audio/flac": ".flac", "audio/aac": ".aac", "audio/webm": ".weba",
    "video/mp4": ".mp4", "video/quicktime": ".mov", "video/webm": ".webm", "video/x-matroska": ".mkv",
}
#: 0050 refuses bigger recordings when the job is priced; this is the second line.
MEDIA_SOURCE_MAX_BYTES = 512 * 1024 * 1024


_COPY_NAME_RE = re.compile(r"^[a-z][a-z0-9_]{0,31}$")


class SourceUnavailable(Exception):
    """The source (a picture, or a voice tool's recording) cannot be read.
    The message names no path."""


def copy_source(media_root: Path, asset_id, mime: str, variants: Sequence[str], dest_dir: Path,
                *, limit: Optional[int] = None, name: str = "source", media: bool = False) -> Path:
    """Copy an asset's picture to ``dest_dir/<name><.ext>`` for a provider call
    (``source``; style references, 0048, are ``ref_<n>``) — or, with
    ``media=True``, a voice tool's recording (0050: audio or video, and
    nothing else).

    The path is built from the asset id alone (never a row's storage_key or a
    name); a symlink anywhere on the way is refused, and the file is opened
    with O_NOFOLLOW. The copy gives the adapters a suffix that matches the
    type the database recorded (``original`` has none)."""
    aid = canonical_id(asset_id)
    if not _COPY_NAME_RE.match(name or ""):
        raise ValueError("not a plain copy name")
    if limit is None:
        limit = MEDIA_SOURCE_MAX_BYTES if media else SOURCE_MAX_BYTES
    if media:
        if mime not in MEDIA_SOURCE_SUFFIX:
            raise SourceUnavailable("this file type cannot be a source for this tool")
        variant, suffix = "original", MEDIA_SOURCE_SUFFIX[mime]
    elif mime in HEIF_MIMES:
        if "display" not in (variants or ()):
            raise SourceUnavailable("the photo has no display copy")
        variant, suffix = "display", ".jpg"
    elif mime in SOURCE_SUFFIX:
        variant, suffix = "original", SOURCE_SUFFIX[mime]
    else:
        raise SourceUnavailable("this image type cannot be a source")
    src = asset_file(media_root, aid, variant)
    for p in (src.parent.parent, src.parent, src):
        if p.is_symlink():
            raise SourceUnavailable("the source is not a plain file")
    if not src.is_file():
        raise SourceUnavailable("the source is not on this worker's media volume")
    dest_dir = Path(dest_dir)
    dest_dir.mkdir(parents=True, exist_ok=True)
    dest = dest_dir / f"{name}{suffix}"
    dest.unlink(missing_ok=True)
    fd = os.open(src, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
    n = 0
    with os.fdopen(fd, "rb") as fin, open(dest, "xb") as fout:
        while True:
            chunk = fin.read(COPY_CHUNK)
            if not chunk:
                break
            n += len(chunk)
            if n > limit:
                raise SourceUnavailable("the source is too large")
            fout.write(chunk)
    if n == 0:
        raise SourceUnavailable("the source is empty")
    return dest


#: Who made a stored file (media_assets.source): a creative job's provider
#: output, one of our own renders (an editor export, migration 0054), or a
#: picture a brand scan read from the customer's own site (migration 0133:
#: 'pipeline', never 'generated', so it is not labelled AI-generated).
STORED_SOURCES = ("generated", "render", "pipeline")


def check_generated(path: Path, expect_kind: Optional[str] = None) -> Tuple[str, str]:
    """The type checks store_generated applies to a generated file before anything is written, as (mime, kind). Callers that
    store several outputs as one result run it on every file first, so a refused second file never leaves the first registered."""
    src = Path(path)
    if not src.is_file() or src.is_symlink() or src.stat().st_size <= 0:
        raise IngestReject("file_missing", "the generated file is missing")
    with open(src, "rb") as f:
        sniffed = sniff(f.read(4096))
    kind = ALLOWED_MIME.get(sniffed or "")
    if kind is None or kind == "caption" or sniffed in HEIF_MIMES:
        raise IngestReject("unsupported_type", "the provider's output is not an accepted image, video or audio file")
    if expect_kind and kind != expect_kind:
        raise IngestReject("type_mismatch", f"expected {expect_kind}, the provider sent {kind}")
    return sniffed, kind


def _variant_failed(variant: str, aid: str, code: int) -> None:
    """One line naming why a stored file has no thumb / proxy: without it a
    caller that needs the variant (a film's review copy) can only say it is
    missing, never why. The file is still stored without it, as before."""
    why = ("refused (frame or memory cap)" if code == REFUSED_EXIT else f"ffmpeg exit {code}" if code != 0
           else "an empty or missing file")
    logger.warning("media library: no %s for %s: %s", variant, aid, why)


def store_generated(path: Path, *, asset_id, org_id: str, store: MediaStore, media_root: Path,
                    tools: Optional[Tools], provenance: Mapping, expect_kind: Optional[str] = None,
                    parent_asset_id: Optional[str] = None, source: str = "generated",
                    project_id: Optional[str] = None, original_name: Optional[str] = None,
                    proxy_maxrate_kbps: Optional[int] = None,
                    runner: Callable[..., int] = run_tool, prober: Callable[..., Probe] = run_probe) -> dict:
    """Put one generated file into the library as ``asset_id`` (``source``
    'generated' for a creative job, 'render' for an editor export; the job's
    organization) the way an upload is stored: the type sniffed from the
    content, ffprobed when ffprobe is here, a thumbnail / proxy when ffmpeg
    is, files under media/<aa>/<uuid>/, then register_asset. A retry with the
    same id rebuilds the same files and gets the same row.
    ``proxy_maxrate_kbps`` caps the proxy's video bitrate (``proxy_command``);
    it is made here, before register_asset, so derived_bytes is its real size."""
    if source not in STORED_SOURCES:
        raise ValueError("not a stored-file source")
    aid = canonical_id(asset_id)
    src = Path(path)
    sniffed, kind = check_generated(src, expect_kind)
    info = prober(tools.ffprobe, src, sniffed) if tools else Probe(kind, sniffed, None, None, None)
    final = asset_dir(media_root, aid)
    work = final.with_name(f".{aid}.part")
    work.parent.mkdir(parents=True, exist_ok=True)
    os.chmod(work.parent, 0o755)
    shutil.rmtree(work, ignore_errors=True)
    work.mkdir(mode=0o755)
    beat = lambda: None  # noqa: E731 — the creative job's own heartbeat thread runs meanwhile
    try:
        nbytes, digest = copy_and_hash(src, work / VARIANT_FILES["original"], src.stat().st_size)
        variants: List[str] = []
        if tools and info.kind in ("image", "video"):
            thumb = work / VARIANT_FILES["thumb"]
            code = runner(thumbnail_command(tools.ffmpeg, work / "original", thumb, info.mime, info.duration),
                          beat, timeout_s=THUMB_TIMEOUT_S, frame_px=frame_px(info))
            if code == 0 and thumb.is_file() and thumb.stat().st_size > 0:
                variants.append("thumb")
            else:
                _variant_failed("thumb", aid, code)
        if tools and info.kind == "video":
            proxy = work / VARIANT_FILES["proxy"]
            code = runner(proxy_command(tools.ffmpeg, work / "original", proxy, info.mime, proxy_maxrate_kbps), beat,
                          timeout_s=proxy_timeout_s(info, nbytes), frame_px=frame_px(info))
            if code == 0 and proxy.is_file() and proxy.stat().st_size > 0:
                variants.append("proxy")
            else:
                _variant_failed("proxy", aid, code)
        derived = 0
        for f in work.iterdir():
            os.chmod(f, 0o644)  # the web container reads these as another user
            if f.name in {VARIANT_FILES[v] for v in variants}:
                derived += f.stat().st_size
            elif f.name != VARIANT_FILES["original"]:
                f.unlink()  # a failed derivation leaves nothing half-made
        if final.exists() and not final.is_symlink():
            shutil.rmtree(final)
        os.replace(work, final)
    except BaseException:
        shutil.rmtree(work, ignore_errors=True)
        raise
    out = store.register(
        asset_id=aid, org=org_id, kind=info.kind, mime=info.mime, bytes=nbytes, sha256=digest,
        source=source, width=info.width, height=info.height, duration_s=info.duration,
        provenance=dict(provenance), derived_bytes=derived, variants=variants,
        parent_asset_id=parent_asset_id,
        # Only when set: a creative job's call stays exactly what it was.
        **({"project_id": canonical_id(project_id)} if project_id else {}),
        **({"original_name": original_name} if original_name else {}),
    )
    if not out or out.get("id") != aid:
        raise StoreUnavailable("register_asset did not record the asset")
    return out


class MediaService:
    """What tools/media_worker.py runs in a loop."""

    def __init__(self, url: str, service_key: str, *, staging_root: Path, media_root: Path, worker_id: str,
                 tools: Tools, store: Optional[MediaStore] = None,
                 clock: Callable[[], float] = time.monotonic):
        self.store = store or MediaStore(url, service_key)
        self.staging_root = Path(staging_root)
        self.media_root = Path(media_root)
        self.worker_id = worker_id
        self.tools = tools
        self.clock = clock
        self._last_house: Optional[float] = None
        self._warned = False

    def housekeeping(self, every_s: float = 600.0) -> None:
        if self._last_house is not None and self.clock() - self._last_house < every_s:
            return
        self._last_house = self.clock()
        gc_staging(self.staging_root)
        purge_deleted(self.store, self.media_root)

    def run_once(self) -> bool:
        """Housekeeping, then at most one ticket. True when one was handled."""
        try:
            self.housekeeping()
            ticket = self.store.claim(self.worker_id)
        except Exception as e:
            if not self._warned:
                logger.warning("media queue unavailable (%s)", str(e) if isinstance(e, RuntimeError)
                               else type(e).__name__)
                self._warned = True
            return False
        self._warned = False
        if not ticket:
            return False
        process_ticket(ticket, store=self.store, staging_root=self.staging_root, media_root=self.media_root,
                       worker_id=self.worker_id, tools=self.tools)
        return True


__all__ = [
    "ALLOWED_MIME", "DEMUXER", "EXT_MIME", "HEIF_MIMES", "IngestReject", "MediaService", "MediaStore", "MediaStoreError", "MediaStoreRefused",
    "MediaStoreUnavailable", "Probe",
    "Tools", "VARIANT_FILES", "asset_dir", "asset_file", "canonical_id", "check_declared", "decode_heic",
    "find_tools", "gc_staging", "heic_available", "heif_has_image_item", "ingest", "interpret_probe",
    "process_ticket", "purge_deleted", "sniff", "staged_path", "storage_key",
    "SourceUnavailable", "copy_source", "store_generated",
]
