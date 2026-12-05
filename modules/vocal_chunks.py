"""S6: UMX made chunked, for the music-check service (tools/music_check_server.py, the only importer).

Kept apart from modules/vocal_check.py because it needs numpy, and vocal_check is imported by every capability import (the
Lyria adapter): an environment without numpy (the security workflow's) must still import the product.
"""

from __future__ import annotations

from typing import Callable, List

import numpy as np

from modules.vocal_check import CheckDidNotRun

#: UMX holds the whole song's spectrogram and its LSTM state at once: 3.2 GB of peak RSS for a 3-minute song on the runner
#: (MEASUREMENT.md section 10). In 30 s windows the peak no longer grows with the song.
CHUNK_S = 30.0
#: The windows overlap by 5 s and are crossfaded there, so each model sees context on both sides of every seam and no second of
#: the song is measured only at a window's edge (where a bidirectional LSTM has context on one side only).
OVERLAP_S = 5.0


def _crossfade_weights(length: int, overlap: int, first: bool, last: bool) -> np.ndarray:
    """LINEAR ramps, so that in every overlap the two windows' weights add up to exactly 1. Linear and not equal-power because the
    two windows' stems in an overlap are two estimates of the SAME signal (correlated, nearly in phase): a linear fade keeps their
    amplitude, while an equal-power fade (whose squares add to 1) would lift a correlated signal by up to 3 dB mid-seam and read a
    seam as louder vocals than the song has. Equal-power is for joining two different signals."""
    w = np.ones(length, dtype=np.float64)
    ramp = (np.arange(overlap, dtype=np.float64) + 0.5) / overlap
    if not first:
        w[:overlap] = ramp
    if not last:
        w[length - overlap:] = 1.0 - ramp
    return w


def window_starts(n: int, size: int, overlap: int) -> List[int]:
    """Where each window starts. Every window is ``size`` long except the last, which ends at the song's end and is always longer
    than the overlap (so its fade-in lies inside it)."""
    if n <= size:
        return [0]
    hop = size - overlap
    starts = [0]
    while starts[-1] + size < n:
        starts.append(starts[-1] + hop)
    return starts


def chunked_separate(separate: Callable[[np.ndarray], np.ndarray], mix: np.ndarray, rate: int,
                     chunk_s: float = CHUNK_S, overlap_s: float = OVERLAP_S) -> np.ndarray:
    """``separate`` (a ``(channels, n) -> (channels, n)`` separator) run on overlapping windows of ``mix`` and stitched back with
    a linear crossfade. A window whose stem has the wrong shape or a non-finite sample fails the whole song: a stem with a hole in
    it would read as a quiet stretch, which is the wrong direction to be wrong in."""
    mix = np.asarray(mix)
    if mix.ndim != 2:
        raise ValueError("mix must be (channels, samples)")
    size, overlap = int(round(chunk_s * rate)), int(round(overlap_s * rate))
    if not 0 < overlap or 2 * overlap > size:
        # Each window fades in over one overlap and out over the next: two fades that met inside one window would overlap
        # each other, and the weights would no longer add to 1.
        raise ValueError("the overlap must be positive and at most half the window")
    n = mix.shape[1]
    starts = window_starts(n, size, overlap)
    if len(starts) == 1:
        return _checked(separate(mix), mix.shape)
    out = np.zeros(mix.shape, dtype=np.float64)
    for i, start in enumerate(starts):
        end = min(n, start + size)
        part = mix[:, start:end]
        stem = _checked(separate(np.ascontiguousarray(part)), part.shape)
        out[:, start:end] += stem * _crossfade_weights(end - start, overlap, i == 0, i == len(starts) - 1)
    return out.astype(mix.dtype if np.issubdtype(mix.dtype, np.floating) else np.float32)


def _checked(stem, shape) -> np.ndarray:
    stem = np.asarray(stem)
    if stem.shape != tuple(shape) or not np.isfinite(stem).all():
        # The measurement tool's own error type is not imported here (it would pull the tool into the adapter); the server
        # maps any exception of the measurement to "check did not run".
        raise CheckDidNotRun("the separator returned a window of the wrong shape or with non-finite samples")
    return stem


def chunked_separator(separate: Callable[[np.ndarray], np.ndarray], rate: int) -> Callable[[np.ndarray], np.ndarray]:
    """``separate`` made chunked, in the shape ``tools/vocal_activity.measure(separate=...)`` takes."""
    return lambda mix: chunked_separate(separate, mix, rate)
