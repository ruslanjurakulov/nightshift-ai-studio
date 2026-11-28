"""The Film sound contract on an Editor document imported from a completed cut."""
from dataclasses import dataclass
from typing import Any, Optional

from modules import film_timeline as ft
from modules import timeline as tl


MIX_FORMAT = 2
MAX_SHOTS = ft.MAX_SCENES * 3
_MIX_KEYS = {"format", "sound", "caption_mode", "dialogue"}
_RANGES = {
    "gain_db": (tl.GAIN_DB_MIN, tl.GAIN_DB_MAX),
    "attack_s": (tl.DUCK_ATTACK_MIN_S, tl.DUCK_ATTACK_MAX_S),
    "release_s": (tl.DUCK_RELEASE_MIN_S, tl.DUCK_RELEASE_MAX_S),
    "ambience_duck_db": (0, tl.DUCK_DB_MAX),
    "dialogue_duck_db": (0, tl.DUCK_DB_MAX),
    "music_duck_db": (0, tl.DUCK_DB_MAX),
}
_SPAN_KEYS = {"ambience_duck_spans", "dialogue_duck_spans", "music_duck_spans"}
_SOUND_KEYS = {"stem", *_RANGES, *_SPAN_KEYS}


def split_document(doc: Any) -> tuple[Any, Any]:
    """Keep the ordinary timeline validator closed to fields it does not render."""
    if not isinstance(doc, dict) or "film_mix" not in doc:
        return doc, None
    clean = dict(doc)
    mix = clean.pop("film_mix")
    if mix is None:
        _invalid("missing mix")
    return clean, mix


def _invalid(field: str) -> None:
    raise tl.TimelineError([f"film mix: {field} is invalid"])


def _bounded(value: Any, low: float, high: float) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and low <= value <= high


def _interval(start: Any, end: Any) -> bool:
    return _bounded(start, 0, tl.MAX_DURATION_S) and _bounded(end, 0, tl.MAX_DURATION_S) and start < end


@dataclass(frozen=True)
class FilmMix:
    sound: Optional[dict]
    caption_mode: str
    dialogue: tuple[tuple[str, float, float], ...]

    @property
    def burn_captions(self) -> bool:
        return self.caption_mode in ("burn", "both")


def validate(mix: Any, norm: dict) -> Optional[FilmMix]:
    if mix is None:
        return None
    if not isinstance(mix, dict) or set(mix) != _MIX_KEYS or type(mix["format"]) is not int or mix["format"] != MIX_FORMAT:
        _invalid("format")
    mode = mix["caption_mode"]
    if mode not in ft.CAPTION_MODES:
        _invalid("caption mode")
    # Users can add ordinary burned captions to a Film with none; the UI records its mode on the same revision.
    if mode == "none" and (norm.get("captions") or {}).get("cues"):
        _invalid("caption mode for an existing cue track")
    picture = {clip["id"]: clip for track in norm["tracks"] if track["kind"] == tl.KIND_V for clip in track["clips"]}
    sound = mix["sound"]
    stems: dict[str, str] = {}
    if sound is not None:
        if not isinstance(sound, dict) or set(sound) != _SOUND_KEYS:
            _invalid("sound settings")
        for key, (low, high) in _RANGES.items():
            if not _bounded(sound[key], low, high):
                _invalid(key)
        for key in _SPAN_KEYS:
            spans = sound[key]
            if not isinstance(spans, list) or len(spans) > MAX_SHOTS:
                _invalid(key)
            end = 0.0
            for pair in spans:
                if not isinstance(pair, list) or len(pair) != 2 or not _interval(*pair) or pair[0] < end:
                    _invalid(key)
                end = pair[1]
        entries = sound["stem"]
        if not isinstance(entries, list) or not 1 <= len(entries) <= MAX_SHOTS:
            _invalid("stem")
        for entry in entries:
            if not isinstance(entry, dict) or set(entry) != {"clip", "role"} or not isinstance(entry["clip"], str):
                _invalid("stem entry")
            cid = entry["clip"]
            clip = picture.get(cid)
            if clip is None or cid in stems or entry["role"] not in ("ambience", "dialogue") or clip.get("audio") or clip.get("freeze"):
                _invalid("stem clip or role")
            stems[cid] = entry["role"]

    beds = sum(len(track["clips"]) for track in norm["tracks"] if track["kind"] == tl.KIND_A)
    beds += sum(1 for clip in picture.values() if clip.get("audio"))
    if beds + bool(stems) > ft.MAX_SOUND_CLIPS:
        _invalid(f"more than {ft.MAX_SOUND_CLIPS} sound inputs")

    regions = mix["dialogue"]
    if not isinstance(regions, list) or len(regions) > MAX_SHOTS or (regions and "dialogue" not in stems.values()):
        _invalid("dialogue")
    dialogue: dict[str, tuple[str, float, float]] = {}
    for region in regions:
        if not isinstance(region, dict) or set(region) != {"clip", "in_s", "out_s"} or not isinstance(region["clip"], str):
            _invalid("dialogue region")
        cid, start, end = region["clip"], region["in_s"], region["out_s"]
        if cid not in picture or cid in dialogue or not _interval(start, end):
            _invalid("dialogue region")
        dialogue[cid] = (cid, start, end)

    for cid in set(dialogue) | {cid for cid, role in stems.items() if role == "dialogue"}:
        clip = picture[cid]
        if clip.get("speed", 1) != 1 or clip.get("reverse") or clip.get("freeze") or tl.clip_ramp_points(clip) is not None:
            _invalid("dialogue clip speed, reverse or freeze")
    return FilmMix(sound=sound, caption_mode=mode, dialogue=tuple(dialogue.values()))


def _merged(spans: list[tuple[float, float]], gap: float) -> list[list[float]]:
    # Film assembly merges on the integer-millisecond clock. Match its boundaries even when decimal sums are inexact.
    ms = [(round(start * 1000), round(end * 1000)) for start, end in spans]
    return [[start / 1000, end / 1000] for start, end in tl.merge_spans(ms, round(gap * 1000))]


def prepare(norm: dict, mix: FilmMix, resolver: tl.AssetResolver) -> tuple[ft.Cut, list[tuple[float, float]]]:
    """Map each original dialogue window into the edited source range. Rebuild the duck envelopes on the current clock."""
    def sounding(clip: dict) -> bool:
        asset = resolver(clip["asset_id"])
        return asset is not None and (asset.kind == tl.ASSET_AUDIO or (asset.kind == tl.ASSET_VIDEO and asset.has_audio is True))

    speech = tl.speech_spans(norm, sounding)
    # The Editor's ordinary V sound stays in its own mix. The Film stem's roles below add their separate dialogue evidence.
    all_speech = list(speech)
    sound = mix.sound
    if sound is not None:
        picture = {clip["id"]: clip for track in norm["tracks"] if track["kind"] == tl.KIND_V for clip in track["clips"]}
        for cid, start, end in mix.dialogue:
            clip = picture[cid]
            lo, hi = max(start, clip["in_s"]), min(end, clip["out_s"])
            if hi > lo:
                offset = clip["start_s"] - clip["in_s"]
                all_speech.append((round(lo + offset, 3), round(hi + offset, 3)))
        gap = sound["attack_s"] + sound["release_s"]
        merged = _merged(all_speech, gap)
        sound = {**sound, "ambience_duck_spans": merged, "dialogue_duck_spans": _merged(speech, gap),
                 "music_duck_spans": merged if sound["music_duck_db"] > 0 else []}
    cut = ft.Cut(doc=norm, sha256=ft.cut_hash(norm, sound), length_s=tl.duration_s(norm), plan={}, srt=None, sound=sound)
    return cut, sorted(all_speech)
