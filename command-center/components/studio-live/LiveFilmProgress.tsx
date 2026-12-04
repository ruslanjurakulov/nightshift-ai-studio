"use client";

import { fmt } from "@/lib/i18n";
import { useI18n } from "@/lib/i18n/context";
import { filmPhase, pickSlot, sceneNodeId, type FilmReading } from "@/lib/studio/liveGraph";
import type { TakeMedia } from "@/lib/studio/timeline";

type Step = {
  id: string;
  stage: "opening" | "shot" | "narration" | "captions" | "assembly";
  scene: number;
  shot: number;
  percent: number | null;
  at: string | null;
  queued?: boolean;
};

function activeSteps(reading: FilmReading): Step[] {
  const { film, segments } = reading;
  if (filmPhase(film.view.film.status, segments) !== "flight") return [];

  // The Live endpoint orders segments newest first. A completed segment can retain its last percentage.
  const segment = segments?.[0];
  if (segment && segment.status !== "running" && segment.status !== "draining") return [];
  if (segment?.assemblyStatus === "running") {
    return [{
      id: segment.id, stage: "assembly", scene: 0, shot: 0,
      percent: segment.assemblyProgress ?? null, at: segment.assemblyProgressAt ?? null,
    }];
  }

  const steps: Step[] = [];
  function add(take: TakeMedia | null, stage: Step["stage"], scene = 0, shot = 0) {
    if (take?.status !== "running") return;
    const report = reading.progress?.get(take.id);
    steps.push({
      id: take.id, stage, scene, shot, percent: report?.progress ?? null, at: report?.at ?? null,
      queued: report?.vendorState === "queued" || report?.vendorState === "in_queue",
    });
  }

  const scenes = [...film.view.scenes].sort((a, b) => a.position - b.position);
  for (const [index, scene] of scenes.entries()) {
    const takes = film.sceneTakes.get(scene.id) ?? [];
    const selected = (kind: string, shot: number) => pickSlot(takes, kind, shot, scene.currentVersion, reading.bases).take;
    if (scene.firstFrame === "keyframe") add(selected("keyframe", 0), "opening", index + 1);
    for (let shot = 1; shot <= scene.shotCount; shot += 1) {
      add(selected(shot === 1 ? "clip" : "extend", shot), "shot", index + 1, shot);
    }
  }
  add(pickSlot(film.filmTakes, "narration", 0, null, reading.bases).take, "narration");
  add(pickSlot(film.filmTakes, "captions", 0, null, reading.bases).take, "captions");
  return steps;
}

/** Captions have measured progress but do not yet have a storyboard node. */
function stageNode(step: Step): string | null {
  switch (step.stage) {
    case "opening": return sceneNodeId(step.scene, "keyframe");
    case "shot": return sceneNodeId(step.scene, "clip");
    case "narration": return "voice";
    case "assembly": return "assembly";
    case "captions": return null;
  }
}

/** The current cut's running work. The lane already supplies overall status and completed counts. */
export function LiveFilmProgress({ reading, stale, onInspect }: {
  reading: FilmReading;
  stale: boolean;
  onInspect: (nodeId: string, trigger: HTMLButtonElement) => void;
}) {
  const { t, locale } = useI18n();
  const steps = stale ? [] : activeSteps(reading);
  if (!steps.length) return null;
  const words = t.studioLive.making;
  const number = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 2 });
  const date = new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "short" });
  return (
    <ul aria-label={words.active} className="m-0 grid list-none gap-1 px-0 py-1 text-xs text-[var(--color-muted)]">
      {steps.map((step) => {
        const label = fmt(words[step.stage], { scene: step.scene, shot: step.shot });
        const time = step.at ? Date.parse(step.at) : NaN;
        const nodeId = stageNode(step);
        return (
          <li key={step.id} className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            {nodeId ? (
              <button type="button" className="ll-inspect-progress" title={t.studioLive.details} onClick={(event) => onInspect(nodeId, event.currentTarget)}>
                {label}<span aria-hidden="true"> ›</span>
              </button>
            ) : <span className="font-medium text-[var(--color-text)]">{label}</span>}
            {step.queued ? <span>{words.queued}</span> : null}
            {step.percent !== null ? (
              <>
                <progress aria-label={label} max={100} value={step.percent} className="h-1.5 w-20 max-w-full accent-current" />
                <span aria-hidden="true" className="tabular-nums">{number.format(step.percent / 100)}</span>
              </>
            ) : null}
            {step.at && Number.isFinite(time) ? (
              <time dateTime={step.at}>{fmt(words.reported, { time: date.format(time) })}</time>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
