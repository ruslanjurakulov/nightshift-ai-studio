"""The pinned weights of tools/vocal_activity.py, numpy-free.

The music-check service (tools/music_check_server.py) must prove at start that the detectors can run (Lens M2, rule 6) without
loading numpy or torch into its own process: it reads these pins and hashes the cached files itself. tools/vocal_activity.py
re-exports every name, so ``va.UMX_VOCALS`` and the rest are unchanged.
"""

from __future__ import annotations

import hashlib
from dataclasses import dataclass
from pathlib import Path
from typing import Mapping

#: Where the weights are cached (``python tools/vocal_activity.py --fetch-only`` fills it).
CACHE_ENV = "VOCAL_MEASURE_CACHE"


def cache_dir(env: Mapping[str, str]) -> Path:
    return Path(env.get(CACHE_ENV) or (Path.home() / ".cache" / "nightshift-vocal-measure"))


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


@dataclass(frozen=True)
class Pinned:
    name: str
    url: str
    sha256: str
    size: int
    licence: str


#: Zenodo 3370489 ("Open-Unmix UMX-HQ", licence "MIT License"). The md5 Zenodo lists (d918985fad0fedf6d9ce89e279aa7218)
#: matched the downloaded file on 2026-11-28, and the sha256 below was computed from that file; its first 8 hex digits are
#: the "b62c91ce" in the file name (torch.hub's own convention), a second, independent confirmation.
UMX_VOCALS = Pinned(
    "vocals-b62c91ce.pth",
    "https://zenodo.org/records/3370489/files/vocals-b62c91ce.pth?download=1",
    "b62c91cedbc7a066f1778ead5b5cecb377aa3a46a31af1cce7c5c8769339d083",
    35637796,
    "MIT",
)
#: Zenodo 3987831 (PANNs pretrained models, CC BY 4.0, attribution in THIRD_PARTY_NOTICES). Zenodo's md5
#: (541141fa2ee191a88f24a3219fff024e) matched the downloaded file on 2026-11-28; the sha256 was computed from it.
PANNS_CNN14 = Pinned(
    "Cnn14_mAP=0.431.pth",
    "https://zenodo.org/records/3987831/files/Cnn14_mAP%3D0.431.pth?download=1",
    "0dc499e40e9761ef5ea061ffc77697697f277f6a960894903df3ada000e34b31",
    327428481,
    "CC-BY-4.0",
)
#: PANNs' own label file (the AudioSet ontology's 527 classes in the model's output order), at a pinned commit.
PANNS_LABELS = Pinned(
    "class_labels_indices.csv",
    "https://raw.githubusercontent.com/qiuqiangkong/audioset_tagging_cnn/"
    "d2f4b8c18eab44737fcc0de1248ae21eb43f6aa4/metadata/class_labels_indices.csv",
    "cdd1049833c4b86127c2773ac0d14a2754b6a6d0d1798002ed5c66e699708429",
    14675,
    "AudioSet ontology labels (CC BY 4.0), shipped in the MIT repository",
)


#: Every file the rule's detectors load (UMX's vocals model, PANNs Cnn14 and its label file). Silero is not part of the rule.
RULE_PINS = (UMX_VOCALS, PANNS_CNN14, PANNS_LABELS)
