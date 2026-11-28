"""The editable document and source mapping for a Film assembly."""

from copy import deepcopy
from typing import Optional

from modules import film_timeline as ft
from modules import timeline as tl

VERSION = 1


def build_snapshot(
    cut: ft.Cut,
    *,
    mix_format: int,
    vtt_asset_id: Optional[str],
    narration_take_id: Optional[str],
) -> dict:
    plan = deepcopy(cut.plan)
    pictures = [clip for track in cut.doc["tracks"] if track["kind"] == "V" for clip in track["clips"]]
    shots = [shot for scene in plan["scenes"] for shot in scene["shots"]]
    for shot, clip in zip(shots, pictures, strict=True):
        if not shot["take_id"] or any(shot[key] != clip[key] for key in ("asset_id", "start_s", "in_s", "out_s")):
            raise ValueError("the render does not identify the take for every picture clip")
        shot["timeline_clip_id"] = clip["id"]

    narration = plan["audio"]["narration"]
    if narration is not None:
        if not narration_take_id:
            raise ValueError("the render does not identify its narration take")
        narration["take_id"] = narration_take_id

    return {
        "version": VERSION,
        "cut_sha256": cut.sha256,
        "cut_format": cut.plan["format"],
        "mix_format": mix_format,
        "duration_s": cut.length_s,
        "caption_mode": cut.plan["captions"]["mode"],
        "vtt_asset_id": vtt_asset_id,
        "caption_cues": list(cut.caption_cues),
        "dialogue_regions": list(cut.dialogue_regions),
        "doc": cut.doc,
        "sound": cut.sound,
        "plan": plan,
        "asset_ids": tl.asset_ids(cut.doc),
    }
