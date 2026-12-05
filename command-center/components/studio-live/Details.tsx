"use client";

/**
 * One step's details beside the board, read-only (CLAUDE.md rule 3): its status, its failure and remedy, its credits, its output.
 * Its own file so the Studio's Plan column can open it without bundling LiveView.
 */
import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, SlidersHorizontal, X } from "lucide-react";
import { useI18n } from "@/lib/i18n/context";
import { fmt } from "@/lib/i18n";
import { useChannelPath } from "@/lib/channels-client";
import { AssetDownloads } from "@/components/media/AssetDownloads";
import { Lamp } from "@/components/studio-canvas/parts";
import { useMediaUrls } from "@/components/studio-timeline/useTimelineData";
import { JOB_ERROR_CODES } from "@/lib/job-errors";
import { utc } from "@/lib/studio/utc";
import { assemblyReasonText, stopReasonText, takeFailureText, type RecoveryOffer } from "@/lib/studio/liveLaneRows";
import type { LiveNode, RunVideoRef } from "@/lib/studio/liveGraph";
import type { MasterSound } from "@/lib/studio/masterSound";
import { nodeName, TONE } from "./StoryBoard";
import { NewProjectLinks } from "./NewProjectLinks";

type T = ReturnType<typeof useI18n>["t"];

/**
 * A failed step's reason and remedy, never a guess: a known word gets its sentence, any other is named as it was stored. A film step
 * on a paused project gets the cause alone and the remedy that works on a paused project (takeFailureText).
 */
export function failureText(t: T, n: LiveNode, run: boolean, filmStatus?: string | null, recovery: RecoveryOffer = null): { reason: string; remedy: string | null } {
  const c = t.studioLive;
  if (run) {
    const code = n.error && (JOB_ERROR_CODES as readonly string[]).includes(n.error) ? (n.error as keyof T["create"]["jobError"]) : null;
    return { reason: code ? t.create.jobError[code] : c.failedNoCode, remedy: null };
  }
  // The assembly's word is a pause word, not a take's error code: it gets the lane's own sentence and remedy (a word no re-run can
  // cure says new project or support, never the panel), so the step's details and the lane never disagree (Probe on #1284).
  if (n.kind === "assembly") {
    const a = assemblyReasonText(n.error ?? null, c.lane.assembly, recovery);
    return { reason: a.text, remedy: a.remedy };
  }
  return takeFailureText(n.error ?? null, filmStatus, { ...c, fmt, assembly: c.lane.assembly }, recovery);
}


function Output({ node }: { node: LiveNode }) {
  const { t } = useI18n();
  const ids = useMemo(() => (node.assetId ? [node.assetId] : []), [node.assetId]);
  const { urls, refresh } = useMediaUrls(ids);
  // A failed step has nothing coming: "nothing to show yet" would promise otherwise.
  if (!node.assetId) return node.text ? <p className="lv-text">{node.text}</p> : node.status === "failed" ? null : <p className="lv-muted">{t.studioLive.noOutput}</p>;
  const m = urls.get(node.assetId);
  if (!m) return <p className="lv-muted">{t.studioLive.loading}</p>;
  // A picture has a thumbnail and no play link (useMediaUrls gives play to video and audio only): Pixel H2.
  const src = m.kind === "image" ? (m.thumb ?? m.play) : m.play;
  if (m.failed || m.unavailable || !src) return <p className="lv-muted">{t.studioLive.outputUnavailable}</p>;
  // eslint-disable-next-line @next/next/no-img-element -- a signed, short-lived library link
  if (m.kind === "image") return <img className="lv-media" src={src} alt="" onError={() => refresh(ids[0])} />;
  if (m.kind === "audio") return <audio className="lv-audio" src={src} controls preload="none" onError={() => refresh(ids[0])} />;
  return <video className="lv-media" src={src} poster={m.thumb ?? undefined} controls preload="metadata" playsInline onError={() => refresh(ids[0])} />;
}

/** Review the scene's saved first frame beside the motion it produced. The
 * companion asset is requested only after the viewer opens the comparison. */
function SceneOutput({ node, stages }: { node: LiveNode; stages: readonly LiveNode[] }) {
  const { t } = useI18n();
  const c = t.studioLive;
  const [compare, setCompare] = useState(false);
  const picture = stages.find(stage => stage.kind === "keyframe" && stage.assetId && stage.status === "done");
  const clip = stages.find(stage => stage.kind === "clip" && stage.assetId && stage.status === "done");
  if (!picture || !clip) return <Output node={node} />;
  return <>
    <button type="button" className="cv-kbtn" aria-pressed={compare} onClick={() => setCompare(value => !value)}>
      {c.compareScene}
    </button>
    <div className={compare ? "lv-output-pair" : undefined}>
      {(compare ? [picture, clip] : [node]).map(stage => (
        <figure key={stage.id} className="lv-output-stage">
          {compare && <figcaption>{c.sceneMedia[stage.kind === "clip" ? "clip" : "keyframe"]}</figcaption>}
          <Output node={stage} />
        </figure>
      ))}
    </div>
  </>;
}

/**
 * The finished video's sound, as its file records it (S2): how the loudness was set and what it measured, and the clips whose sound
 * was paid for or left out. A file without the record reads "unknown", with its cause, never as if all were well (rule 5).
 */
function FinalSound({ sound }: { sound: MasterSound }) {
  const { t, locale } = useI18n();
  const c = t.studioLive.sound;
  const loc = locale === "uz" ? "uz-Latn-UZ" : locale;
  // A number keeps its unit (Pixel L4); a value not recorded is the phrase alone, never "not recorded LU" (Pixel M1).
  const value = (v: number | null, unit: "lufs" | "dbtp" | "lu") =>
    v === null ? (
      <span>{c.notRecorded}</span>
    ) : (
      <span className="lv-num">
        {v.toLocaleString(loc, { maximumFractionDigits: 1 })}
        {"\u00a0"}
        <abbr title={c.unitTitles[unit]}>{c.units[unit]}</abbr>
      </span>
    );
  const count = (v: number | null) => (v === null ? c.notRecorded : v.toLocaleString(loc));
  const measured = (m: { i: number | null; tp: number | null; lra: number | null }) => {
    const parts = { i: value(m.i, "lufs"), tp: value(m.tp, "dbtp"), lra: value(m.lra, "lu") };
    return c.measured.split(/(\{i\}|\{tp\}|\{lra\})/).map((piece, k) => {
      const key = piece.slice(1, -1) as keyof typeof parts;
      return piece.startsWith("{") && key in parts ? <span key={k}>{parts[key]}</span> : piece;
    });
  };
  const unknown = sound.state === "unknown" ? { read_failed: c.unknownReadFailed, made_before: c.unknownMadeBefore, no_record: c.unknownNoRecord }[sound.cause] : null;
  return (
    <div className="lv-final-sound" data-testid="live-final-sound" data-state={sound.state} data-cause={sound.state === "unknown" ? sound.cause : undefined}>
      <h3>{c.title}</h3>
      {unknown ? <p className="lv-muted">{unknown}</p> : null}
      {sound.state === "none" ? <p className="lv-muted">{c.none}</p> : null}
      {sound.state === "ready" ? (
        <>
          <p data-testid="live-final-loudness" data-mode={sound.mode}>
            {sound.mode === "linear" ? c.linear : sound.mode === "dynamic" ? c.dynamic : sound.mode === "silent" ? c.silent : c.modeUnknown}
          </p>
          {sound.mode !== "silent" ? (
            <p className="lv-muted" data-testid="live-final-measured">
              {measured(sound.measured)}
            </p>
          ) : null}
          {sound.paidUnused === null || sound.paidUnused > 0 ? (
            <p data-testid="live-final-paid">{fmt(c.paidUnused, { n: count(sound.paidUnused) })}</p>
          ) : null}
          {sound.defaultUnused === null || sound.defaultUnused > 0 ? (
            <p className="lv-muted" data-testid="live-final-default">
              {fmt(c.defaultUnused, { n: count(sound.defaultUnused) })}
            </p>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

export function Details({
  node,
  nodes,
  onSelect,
  run,
  filmId,
  filmStatus,
  recovery = null,
  video,
  onClose,
}: {
  node: LiveNode;
  nodes: readonly LiveNode[];
  onSelect: (id: string) => void;
  run: boolean;
  filmId: string | null;
  /** The film's status (films.status), so a failed step's remedy is one that works on it; undefined for a run. */
  filmStatus?: string | null;
  /** LiveView's recovery offer for this reader (the panel, or "ask an admin"), so a paused film's remedy is one they can act on. */
  recovery?: RecoveryOffer;
  /** undefined: the route did not say (an older answer); null: no video row readable for this run yet. */
  video?: RunVideoRef | null;
  onClose: () => void;
}) {
  const { t, locale } = useI18n();
  const c = t.studioLive;
  const path = useChannelPath();
  const closeRef = useRef<HTMLButtonElement>(null);
  const stagesRef = useRef<HTMLDivElement>(null);
  const previousRef = useRef<HTMLButtonElement>(null);
  const nextRef = useRef<HTMLButtonElement>(null);
  const scenes = useMemo(() => {
    const byScene = new Map<number, LiveNode[]>();
    for (const n of nodes) {
      if (n.scene == null || (n.kind !== "clip" && n.kind !== "keyframe")) continue;
      const steps = byScene.get(n.scene) ?? [];
      steps.push(n);
      byScene.set(n.scene, steps);
    }
    return [...byScene].sort(([a], [b]) => a - b).filter(([, steps]) => steps.some((step) => step.status !== "none"));
  }, [nodes]);
  const index = node.kind === "clip" || node.kind === "keyframe" ? scenes.findIndex(([scene]) => scene === node.scene) : -1;
  const stages = scenes[index]?.[1].filter((stage) => stage.status !== "none") ?? [];
  function stageForScene(position: number) {
    const steps = scenes[position]?.[1].filter((step) => step.status !== "none");
    return steps?.find((step) => step.kind === node.kind) ?? steps?.[0];
  }
  const previous = index >= 0 ? stageForScene(index - 1) : undefined;
  const next = index >= 0 ? stageForScene(index + 1) : undefined;
  function browse(step: LiveNode | undefined, button: HTMLElement | null) {
    if (!step) return;
    button?.focus({ preventScroll: true });
    onSelect(step.id);
  }
  // preventScroll: focusing the close key must not scroll the page and hide the plan's title (S4 MEDIUM 4).
  useEffect(() => {
    if (!stagesRef.current?.contains(document.activeElement)) closeRef.current?.focus({ preventScroll: true });
  }, [node.id]);
  return (
    <aside
      className="lv-details"
      aria-label={c.details}
      data-testid="live-details"
      onKeyDown={(event) => {
        if (index < 0 || scenes.length < 2 || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        // Native player keys and sliders (including picture comparison) belong to the focused control.
        if (event.target instanceof HTMLSelectElement || (event.target !== closeRef.current && !stagesRef.current?.contains(event.target as Node))) return;
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        event.stopPropagation();
        if (event.key === "ArrowLeft") browse(previous, previousRef.current);
        else browse(next, nextRef.current);
      }}
    >
      <div className="lv-details-head">
        <h2 aria-live="polite">{nodeName(t, node)}</h2>
        <button type="button" ref={closeRef} className="cv-kbtn" onClick={onClose} aria-label={c.close}>
          <X aria-hidden className="size-4" />
        </button>
      </div>
      {(index >= 0 && scenes.length > 1 || stages.length > 1) && <div ref={stagesRef} className="lv-scene-tools">
        {index >= 0 && scenes.length > 1 && (
          <div className="lv-scene-browse" role="group" aria-label={c.sceneNav.label}>
            <button ref={previousRef} type="button" className="cv-kbtn" data-inspect-scene="" aria-label={c.sceneNav.previous}
              title={c.sceneNav.previous} aria-keyshortcuts="ArrowLeft" aria-disabled={!previous} onClick={() => browse(previous, previousRef.current)}>
              <ChevronLeft aria-hidden className="size-4" />
            </button>
            <select className="lv-scene-select" data-inspect-scene="" aria-label={c.sceneNav.jump}
              value={node.scene} onChange={event => {
                const position = scenes.findIndex(([number]) => number === Number(event.currentTarget.value));
                browse(stageForScene(position), event.currentTarget);
              }}>
              {scenes.map(([number, steps]) => {
                const title = steps.find(step => step.sceneTitle)?.sceneTitle;
                const label = fmt(c.plan.card.scene, { n: number });
                return <option key={number} value={number}>{title ? `${title} · ${label}` : label}</option>;
              })}
            </select>
            <span className="ds-mono">{index + 1}/{scenes.length}</span>
            <button ref={nextRef} type="button" className="cv-kbtn" data-inspect-scene="" aria-label={c.sceneNav.next}
              title={c.sceneNav.next} aria-keyshortcuts="ArrowRight" aria-disabled={!next} onClick={() => browse(next, nextRef.current)}>
              <ChevronRight aria-hidden className="size-4" />
            </button>
          </div>
        )}
        {stages.length > 1 && <div role="group" aria-label={fmt(c.plan.card.scene, { n: node.scene ?? "" })} className="lv-scene-media">
          {stages.map((stage) => (
            <button key={stage.id} type="button" className="cv-kbtn" data-inspect-stage={stage.id} aria-pressed={stage.id === node.id}
              onClick={(event) => {
                event.currentTarget.focus({ preventScroll: true });
                onSelect(stage.id);
              }}>
              {c.sceneMedia[stage.kind === "clip" ? "clip" : "keyframe"]}
            </button>
          ))}
        </div>}
      </div>}
      <Lamp tone={TONE[node.status]} live={node.status === "working"} label={c.status[node.status]} />
      {node.status === "failed" ? (
        (() => {
          const f = failureText(t, node, run, filmStatus, recovery);
          return (
            <div className="lv-fail" role="status" data-testid="live-failure">
              <p>{f.reason}</p>
              {f.remedy ? <p>{f.remedy}</p> : null}
              {f.remedy && f.remedy === c.lane.assembly.remedyNewProject && filmId ? <NewProjectLinks filmId={filmId} testIdPrefix="live-failure" /> : null}
            </div>
          );
        })()
      ) : null}
      {node.kind === "assembly" && node.stoppedOn && node.status !== "failed" ? (
        (() => {
          // The run stopped before its assembly: the step reads "Not reached", so say why and what works (Probe, S4; rule 5).
          const why = stopReasonText(node.error ?? null, node.stoppedOn, c.lane.assembly, recovery);
          return (
            <div className="lv-fail" role="status" data-testid="live-stop">
              <p>{why.text}</p>
              <p>{why.remedy}</p>
              {why.remedy === c.lane.assembly.remedyNewProject && filmId ? <NewProjectLinks filmId={filmId} testIdPrefix="live-stop" /> : null}
            </div>
          );
        })()
      ) : null}
      {node.kind === "upload" ? (
        <p data-testid="live-privacy">{node.privacy === "private" ? c.privacyPrivate : node.privacy ? fmt(c.privacyOther, { privacy: c.privacyWords[node.privacy] ?? node.privacy }) : c.privacyUnknown}</p>
      ) : null}
      {run && node.kind === "upload" && video !== undefined ? (
        // The run's video page holds the existing "Publish to platforms" panel: the person sends from there, after its checks.
        video ? (
          <Link className="cv-kbtn" href={path(`/videos/${encodeURIComponent(video.id)}`)} data-testid="live-open-video">
            {c.openVideo}
          </Link>
        ) : (
          <p className="lv-muted" data-testid="live-video-after-sync">
            {c.videoAfterSync}
          </p>
        )
      ) : null}
      {node.cast?.length ? (
        <p className="lv-muted" data-testid="live-cast">
          {fmt(c.plan.castLine, { names: node.cast.map((n) => n || c.plan.card.unnamed).join(", ") })}
        </p>
      ) : null}
      {!run && node.status === "draft" ? (
        // A planned step has no money on it yet: the backend prices the whole plan when Create is pressed (Pixel L3).
        <p className="lv-muted" data-testid="live-credits">
          {c.plan.pricedAtCreate}
        </p>
      ) : !run ? (
        <p className="lv-muted" data-testid="live-credits">
          {node.credits
            ? [
                node.credits.held === null ? c.creditsHeldUnrecorded : fmt(c.creditsHeld, { n: node.credits.held }),
                node.credits.charged === null ? c.creditsChargedUnrecorded : fmt(c.creditsCharged, { n: node.credits.charged }),
              ].join(" · ")
            : c.creditsNone}
        </p>
      ) : node.at ? (
        <p className="lv-muted">{fmt(c.recordedAt, { time: utc(node.at).toLocaleString(locale === "uz" ? "uz-Latn-UZ" : locale) })}</p>
      ) : null}
      {!run ? <SceneOutput key={node.scene ?? node.id} node={node} stages={stages} /> : null}
      {!run && filmId && node.sceneId && (
        <Link className="cv-kbtn" href={path(`/studio?view=timeline&film=${encodeURIComponent(filmId)}&scene=${encodeURIComponent(node.sceneId)}`)}>
          <SlidersHorizontal size={16} aria-hidden />{c.openSceneTimeline}
        </Link>
      )}
      {node.kind === "final" && node.assetId ? (
        <div className="lv-final" data-testid="live-final">
          <AssetDownloads assetId={node.assetId} preview="ready" captions={node.captions ? "film" : false} />
          <FinalSound sound={node.sound ?? { state: "unknown", cause: "read_failed" }} />
          {filmId ? (
            <Link className="cv-kbtn" href={path(`/studio?view=timeline&film=${filmId}`)} data-testid="live-open-timeline">
              {c.openTimeline}
            </Link>
          ) : null}
        </div>
      ) : null}
    </aside>
  );
}
