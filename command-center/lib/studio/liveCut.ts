import { pickSlot, type FilmReading } from "@/lib/studio/liveGraph";
import type { LiveLane, VideoPiece } from "@/lib/studio/liveLane";
import type { MediaUrls } from "@/components/studio-timeline/useTimelineData";

export const MUSIC_PIECE = "a:music";

export function liveSceneStills(reading: FilmReading): ReadonlyMap<string, string> {
  const stills = new Map<string, string>();
  for (const scene of reading.film.view.scenes) {
    if (scene.firstFrame === "asset" && !scene.firstFrameMissing && scene.firstFrameAssetId) {
      stills.set(scene.id, scene.firstFrameAssetId);
    } else if (scene.firstFrame === "keyframe") {
      const takes = reading.film.sceneTakes.get(scene.id) ?? [];
      const { take } = pickSlot(takes, "keyframe", 0, scene.currentVersion, reading.bases);
      if (take?.status === "completed" && take.resultAssetId) stills.set(scene.id, take.resultAssetId);
    }
  }
  return stills;
}

export interface CutMedia {
  assetId: string;
  url: string;
}

export interface CutPiece {
  id: string;
  kind: "video" | "audio";
  /** Recorded IDs stay stable when signed URLs expire or are refreshed. */
  mediaId: string | null;
  stillId: string | null;
  media: CutMedia | null;
  still: CutMedia | null;
  start: number | null;
  inPoint: number;
  length: number | null;
  /** True only for a cut whose trim is known. Planned widths are not playback limits. */
  limit: number | null;
  waiting: boolean;
  unavailable: boolean;
}

function chosenUrl(urls: ReadonlyMap<string, MediaUrls>, id: string | null, kind: "video" | "image" | "audio"): CutMedia | null {
  if (!id) return null;
  const entry = urls.get(id);
  if (!entry || entry.failed || entry.unavailable || entry.kind !== kind) return null;
  const url = kind === "image" ? entry.thumb : entry.play;
  return url ? { assetId: id, url } : null;
}

export function liveCutPieces(
  lane: LiveLane,
  stills: ReadonlyMap<string, string>,
  musicId: string | null,
  urls: ReadonlyMap<string, MediaUrls>,
): CutPiece[] {
  const pieces = [...lane.video, ...lane.audio, ...(lane.master ? [lane.master] : [])].map((piece): CutPiece => {
    const kind = piece.track === "audio" ? "audio" : "video";
    const posterId = piece.track === "video" && piece.shot === 1 ? stills.get(piece.sceneId) ?? null : null;
    const media = piece.state === "landed" ? chosenUrl(urls, piece.assetId, kind) : null;
    const still = chosenUrl(urls, posterId, "image");
    const waiting = [piece.assetId, posterId].some((id) => id !== null && !urls.has(id));
    const unavailable = !waiting && !media && !still && (!!piece.assetId || !!posterId || piece.state === "unknown" || piece.state === "failed");
    const video = piece.track === "video" ? piece as VideoPiece : null;
    return {
      id: piece.id,
      kind,
      mediaId: piece.state === "landed" ? piece.assetId : null,
      stillId: posterId,
      media,
      still,
      start: piece.start,
      inPoint: video?.inPoint ?? 0,
      length: piece.length,
      limit: video?.lengthBasis === "measured" ? video.length : null,
      waiting,
      unavailable,
    };
  });
  if (musicId) {
    const media = chosenUrl(urls, musicId, "audio");
    const entry = urls.get(musicId);
    pieces.push({
      id: MUSIC_PIECE, kind: "audio", mediaId: musicId, stillId: null, media, still: null, start: 0, inPoint: 0,
      length: entry?.durationS ?? null, limit: null, waiting: !entry, unavailable: !!entry && !media,
    });
  }
  return pieces;
}

type CutKind = "media" | "still";
export type CutArrivals = ReadonlyMap<string, number>;
const arrivalKey = (id: string, kind: CutKind, asset: string) => `${id}/${kind}/${asset}`;

/** New asset IDs, in read order. Clips win over newly landed stills in the same reading. */
export function recordCutArrivals(previous: CutArrivals, cuts: readonly CutPiece[]): CutArrivals {
  let next: Map<string, number> | null = null;
  const scenes = cuts.filter((cut) => cut.id.startsWith("v:"));
  for (const kind of ["still", "media"] as const) {
    for (const cut of scenes) {
      const id = kind === "still" ? cut.stillId : cut.mediaId;
      if (!id) continue;
      const key = arrivalKey(cut.id, kind, id);
      if (previous.has(key)) continue;
      next ??= new Map(previous);
      next.set(key, next.size + 1);
    }
  }
  return next ?? previous;
}

export function automaticCut(cuts: readonly CutPiece[], arrivals: CutArrivals): CutPiece | null {
  const master = cuts.find((cut) => cut.id === "m:master" && cut.media);
  if (master) return master;
  let selected: CutPiece | null = null;
  let rank = 0;
  for (const cut of cuts) {
    if (!cut.id.startsWith("v:")) continue;
    const asset = cut.media ?? cut.still;
    if (!asset) continue;
    const score = arrivals.get(arrivalKey(cut.id, cut.media ? "media" : "still", asset.assetId)) ?? 0;
    if (score > rank) {
      selected = cut;
      rank = score;
    }
  }
  return selected ?? cuts.find((cut) => cut.id.startsWith("v:")) ?? null;
}
