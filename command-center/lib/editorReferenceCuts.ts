import { MAX_WAVEFORM_SECONDS } from "@/lib/waveform";

export const VISUAL_SCAN_SECONDS = 60;
const STEP = 0.25;
const STABILITY_SECONDS = 0.10;
const MIN_CHANGE = 0.20;

type Frame = Uint8ClampedArray;
type Sample = (seconds: number) => Promise<Frame>;

function distance(a: Frame, b: Frame): number {
  let difference = 0;
  for (let i = 0; i < a.length; i += 4) {
    difference += Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
  }
  return difference / (a.length / 4 * 3 * 255);
}

/** Narrow a coarse change to an abrupt transition. Smooth fades lose their contrast when narrowed. */
async function boundary(sample: Sample, from: number, to: number, left: Frame, right: Frame, duration: number, fps: number) {
  while (to - from > 0.5 / fps) {
    const mid = (from + to) / 2;
    const frame = await sample(mid);
    if (distance(left, frame) >= distance(frame, right)) {
      to = mid;
      right = frame;
    } else {
      from = mid;
      left = frame;
    }
  }
  if (distance(left, right) < MIN_CHANGE) return null;
  // A short flash can look like two edits. Compare across both sides of the candidate as well.
  const before = await sample(Math.max(0, from - STABILITY_SECONDS));
  const after = await sample(Math.min(duration, to + STABILITY_SECONDS));
  return distance(before, after) >= MIN_CHANGE ? to : null;
}

export async function detectReferenceCuts(sample: Sample, duration: number, fps: number): Promise<number[]> {
  if (!(duration > 0) || !Number.isFinite(duration) || !(fps > 0) || !Number.isFinite(fps)) return [];
  const end = Math.min(duration, VISUAL_SCAN_SECONDS);
  const cuts: number[] = [];
  let from = 0;
  let left = await sample(0);
  while (from < end) {
    const to = Math.min(from + STEP, end);
    const right = await sample(to);
    if (distance(left, right) >= MIN_CHANGE) {
      const cut = await boundary(sample, from, to, left, right, end, fps);
      if (cut !== null) cuts.push(cut);
    }
    from = to;
    left = right;
  }
  return cuts;
}

function mediaEvent(video: HTMLVideoElement, event: "loadeddata" | "seeked", signal: AbortSignal, start: () => void): Promise<void> {
  return new Promise((resolve, reject) => {
    function finish(error?: Error) {
      clearTimeout(timer);
      video.removeEventListener(event, ready);
      video.removeEventListener("error", failed);
      signal.removeEventListener("abort", aborted);
      if (error) reject(error);
      else resolve();
    }
    const ready = () => finish();
    const failed = () => finish(new Error("Video frame unavailable"));
    const aborted = () => finish(new DOMException("Cancelled", "AbortError"));
    const timer = setTimeout(failed, 5000);
    video.addEventListener(event, ready);
    video.addEventListener("error", failed);
    signal.addEventListener("abort", aborted);
    if (signal.aborted) { aborted(); return; }
    try { start(); } catch { failed(); }
  });
}

/** Decode local frames into a small scratch canvas. Only suggested times leave this function. */
export async function visualCutsFor(url: string, remaining: number, fps: number, signal: AbortSignal) {
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  try {
    await mediaEvent(video, "loadeddata", signal, () => { video.src = url; });
    if (!video.videoWidth || !Number.isFinite(video.duration)) throw new Error("No video frames");
    if (video.duration > MAX_WAVEFORM_SECONDS) return { status: "too_large" } as const;
    const canvas = document.createElement("canvas");
    canvas.width = 32;
    canvas.height = 18;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) throw new Error("Canvas unavailable");
    const sample: Sample = async seconds => {
      if (signal.aborted) throw new DOMException("Cancelled", "AbortError");
      // Seeking exactly to the end can clear the last decoded picture on some players.
      const at = Math.min(seconds, Math.max(0, video.duration - 0.001));
      if (video.currentTime !== at) await mediaEvent(video, "seeked", signal, () => { video.currentTime = at; });
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      return ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    };
    const points = await detectReferenceCuts(sample, Math.min(remaining, video.duration), fps);
    return { status: "ready", points } as const;
  } finally {
    video.removeAttribute("src");
    video.load();
  }
}
