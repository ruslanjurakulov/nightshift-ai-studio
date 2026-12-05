"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { filmSceneFromSearch, replaceFilmScene } from "@/lib/studio/workspaceNavigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "@/lib/i18n/context";
import { fmt } from "@/lib/i18n";
import { useChannelPath } from "@/lib/channels-client";
import { useBrainBrief, handoffTarget } from "./useBrainBrief";
import { ActivityPanel } from "./ActivityPanel";
import { logLines, type LogLine } from "@/lib/studio/liveLane";
import { LiveLane } from "./LiveLane";
import { FilmRecovery, filmRecoveryKey } from "./FilmRecovery";
import { parseFilmId } from "@/lib/films";
import { recoveryOfferFor, type RecoveryOffer } from "@/lib/studio/liveLaneRows";
import { utc } from "@/lib/studio/utc";
import { type Brief, type BriefHandoff, type LiveGraph, type LiveStatus, type Activity, type ActivityItem } from "@/lib/studio/liveGraph";
import { useLiveGraph, type LiveTarget } from "./useLiveGraph";
import { nodeName, StoryBoard } from "./StoryBoard";
import { Details, failureText } from "./Details";
import { useInspectorSelection } from "./useInspectorSelection";
import { useBoardModel } from "./useBoardModel";
import { hasLitStep, type BoardInput } from "@/lib/studio/boardModel";
import { nsMarkOnce } from "@/lib/studio/nsMark";
import type { FilmEditorScope } from "@/lib/studio/filmEditor";
import "@/components/studio-canvas/studio-canvas.css";
import "./studio-live.css";

/** Signing in again returns to this very plan (Pixel M10), as AssetDownloads does. */
function loginHref(): string {
  const here = typeof window === "undefined" ? "/" : window.location.pathname + window.location.search;
  return `/login?next=${encodeURIComponent(here || "/")}`;
}

/** system_events.ts is text, often a naive utcnow().isoformat(): read without an offset it would be local time (Lens M1). */
export { utc };

export { nodeName, Details, failureText };

/**
 * The live target a brief's handoff names, one object per handoff and not per render: every read of the brief makes a new handoff
 * object, and a new target each render fed the board a new reading each frame (React H1: 53 commits a second after a handoff,
 * forever). Keyed on the handoff's fields.
 */
export function useHandoffTarget(handoff: BriefHandoff | null): LiveTarget | null {
  const key = handoff ? JSON.stringify(handoff) : null;
  // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the handoff's fields, not on its object identity
  return useMemo(() => (handoff ? handoffTarget(handoff) : null), [key]);
}

/** A channel run's live facts: GitHub's own status of the dispatched job, and the run's credit hold. Only what was read is said. */
function RunFacts({ graph }: { graph: LiveGraph }) {
  const { t } = useI18n();
  const c = t.studioLive;
  const w = graph.workflow;
  const h = graph.hold;
  const wf = w === undefined ? null : w === null ? c.workflow.unknown : w.state === "completed" ? c.workflow[w.conclusion] : c.workflow[w.state];
  const hold = !h
    ? null
    : h.state === "open"
      ? h.amount === null ? c.holdOpenUnknown : fmt(c.holdOpen, { n: h.amount })
      : h.state === "captured"
        ? h.captured === null ? c.holdCapturedUnknown : fmt(c.holdCaptured, { n: h.captured })
        : c.holdReleased;
  return (
    <ul className="lv-facts" data-testid="live-run-facts">
      {wf ? <li data-testid="live-workflow">{wf}</li> : null}
      {hold ? <li data-testid="live-hold">{hold}</li> : null}
    </ul>
  );
}

/**
 * The Studio's live view of one plan (item 5): a short film or a channel video, its steps drawn as nodes whose lamps follow the real
 * rows as they change. The board itself has no key that starts, repeats or charges production (CLAUDE.md rule 3); a failed step
 * shows its reason and remedy. A paused film gets one separate recovery panel: it asks the database for a resume quote, and only
 * a person's confirmation of that exact quote calls the audited SQL (start_film_resume / rerun_film_assembly). At phone width the
 * board becomes a list of the same steps.
 */
export function LiveView({
  filmStudio,
  target: given,
  initialSceneId = null,
  brief: givenBrief = null,
  brain = null,
  editorScope = null,
}: {
  filmStudio: boolean;
  target: LiveTarget | null;
  initialSceneId?: string | null;
  brief?: Brief | null;
  /** A Nightshift AI conversation (?brain=): its brief is drawn as a draft, and its handoff, once Create is pressed, is followed live. */
  brain?: string | null;
  editorScope?: FilmEditorScope | null;
}) {
  const { t } = useI18n();
  const c = t.studioLive;
  const studioPath = useChannelPath();
  const routedFilm = given?.kind === "film" ? given.id : null;
  const routeScene = filmSceneFromSearch(useSearchParams(), "live", routedFilm);
  const handoffScene = routeScene === undefined ? initialSceneId : routeScene;
  const brainRead = useBrainBrief(given || givenBrief ? null : brain);
  const brief = givenBrief ?? (brainRead.load.state === "ready" ? brainRead.load.brief : null);
  // After Create the brief names what was made; the view follows it in place. The scene cards keep their ids because both graphs key
  // them by the scene's position (liveGraph sceneNodeId): the brief's scene ids are not the film's, so keyed by id they never matched.
  const fromHandoff = useHandoffTarget(brief?.handoff ?? null);
  const target = given ?? fromHandoff;
  const run = target?.kind === "run" || target?.kind === "window" || (!target && brief?.kind === "long");
  const shown = filmStudio || run ? target : null;
  const { load, stale, retry, realtime } = useLiveGraph(shown);
  // Before Create there is no target: the brief so far is drawn as DRAFT steps (no lamp, a price only where the backend gave one).
  // After Create the same position-keyed ids light from the database (boardModel: proposing/planning/ready, then making/assembled),
  // and the brief's character, place and prop cards stay until the film has its own.
  const draft = !target && !!brief;
  const boardInput = useMemo<BoardInput | null>(() => {
    if (!target && brief) return { source: "brief", brief };
    if (load.state === "ready") return { source: "live", graph: load.graph };
    // Between Create and the film's first reading, the brief stays drawn: the same cards, about to light.
    if (brief && shown && load.state === "loading") return { source: "brief", brief };
    return null;
  }, [target, shown, brief, load]);
  // A conversation stays one plan across its Create (its film is the same plan); otherwise the plan is the target.
  const boardPlan = brain && !given ? `brain:${brain}` : target ? (target.kind === "window" ? `window:${target.channel}:${target.since}` : `${target.kind}:${target.id}`) : null;
  const { selected, setSelected, open, openedAt } = useInspectorSelection(boardPlan);
  const model = useBoardModel(boardInput, boardPlan);
  const graph = model?.graph ?? null;
  function inspectNode(id: string | null, enter: (id: string | null) => void) {
    if (routedFilm && id) replaceFilmScene(studioPath("/studio"), "live", routedFilm, graph?.nodes.find((node) => node.id === id)?.sceneId ?? null);
    enter(id);
  }
  const sel = graph?.nodes.find((n) => n.id === selected) ?? null;
  // The Activity lines. A film's reading gives the log's newest 50, so lines read earlier stay on screen (gathered by line id); a
  // run's routes answer the whole window, so its lines are replaced. Only a reading of THIS plan counts: for one render after a
  // switch the previous plan's reading is still on screen, and its lines must never land under the new plan (Lens HIGH).
  const planKey = target ? (target.kind === "window" ? `window:${target.channel}:${target.since}` : `${target.kind}:${target.id}`) : null;
  const current = !draft && load.state === "ready" && load.key === planKey ? load : null;
  const reading = current?.graph.activity ?? null;
  // Recovery is offered only for a paused film whose newest segment has settled or released its hold (nothing still running), and
  // only to a reader the route named as the open workspace's owner or admin; the database decides everything else at quote time.
  const recoveryFilm = current?.film?.film.view.film;
  const recoveryViewer = current?.film?.viewerId;
  const lastSegment = current?.film?.segments?.[0];
  const recoverySegment = recoveryFilm?.status === "paused" && (lastSegment?.status === "settled" || lastSegment?.status === "released")
    ? parseFilmId(lastSegment.id)
    : null;
  // A settled segment whose id is not one the panel can use mounts no panel: the page cannot say, rather than point at nothing.
  const settledUnusable = (lastSegment?.status === "settled" || lastSegment?.status === "released") && !recoverySegment;
  const recoveryOffer: RecoveryOffer = settledUnusable ? null : recoveryOfferFor(recoveryFilm?.status, lastSegment, recoveryViewer, true);
  const [gathered, setGathered] = useState<{ key: string | null; items: ActivityItem[]; total: number | null }>({ key: null, items: [], total: null });
  useEffect(() => {
    if (!reading || !planKey) return;
    setGathered((prev) => {
      const byId = new Map(run || prev.key !== planKey ? [] : prev.items.map((it) => [it.id, it] as const));
      for (const it of reading.items) byId.set(it.id, it);
      const items = [...byId.values()].sort((x, y) => utc(x.at).getTime() - utc(y.at).getTime() || x.id.localeCompare(y.id));
      // The total is stored with the lines it counts, so "N not shown" never pairs a new total with the previous lines.
      return { key: planKey, items, total: reading.total };
    });
  }, [reading, planKey, run]);
  const activity: Activity | null = useMemo(
    () => (reading && gathered.key === planKey ? { items: gathered.items, total: gathered.total, cut: reading.cut } : null),
    [reading, gathered, planKey],
  );
  // A project's log in the reference style: one line per recorded film_events row, tagged from the row (lib/studio/liveLane.ts).
  // `activity` is non-null only for a reading of THIS plan, so load.film is that plan's reading too.
  const filmReading = target?.kind === "film" && activity && load.state === "ready" ? load.film : null;
  // The previous lines of this plan go back in: a line built from its row keeps its tag (clip-02.2) once the row leaves the window.
  const prevLogs = useRef<{ key: string | null; lines: LogLine[] } | null>(null);
  const logs = useMemo(
    () => (filmReading && activity ? logLines(filmReading, activity, prevLogs.current?.key === planKey ? prevLogs.current.lines : null) : null),
    [filmReading, activity, planKey],
  );
  useEffect(() => {
    if (logs) prevLogs.current = { key: planKey, lines: logs };
  }, [logs, planKey]);
  // Closing the details gives focus back to the step it was opened from, not to the page (Pixel M2). The card is focused before the
  // panel unmounts: focusing it after, the browser has already dropped focus to <body>.
  const close = () => {
    const cards = [...document.querySelectorAll<HTMLElement>(".lv-card")];
    const find = (id: string | null) => cards.find((el) => el.dataset.nodeId === id);
    (find(openedAt) ?? find(selected))?.focus({ preventScroll: true });
    setSelected(null);
  };
  // Escape closes the details wherever focus is: after a click on another card focus is on that card, not in the panel (Lens).
  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    if (!selected) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) closeRef.current();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [selected]);
  // The steps that turned done since the last reading: only they play the "turning on" ring, never every done card on first load.
  const seen = useRef<Map<string, LiveStatus> | null>(null);
  const [lit, setLit] = useState<ReadonlySet<string>>(new Set());
  // The reading's source: a brief's draft and the film's live rows are not one series. Opening a finished film after its brief was
  // drawn is a first reading of the film, so nothing rings (Lens M1). The ring plays once per change (a CSS animation of 1); a card
  // that keeps `data-lit` across readings does not replay it.
  // Read off the model the graph came from (a frame after its input), so the reset lands with the film's first graph, not before it.
  const source = model ? (model.stage === "making" || model.stage === "assembled" ? "live" : "brief") : null;
  const seenSource = useRef(source);
  useEffect(() => {
    if (!graph) return;
    if (seenSource.current !== source) {
      seenSource.current = source;
      seen.current = null;
    }
    const before = seen.current;
    setLit(new Set(before ? graph.nodes.filter((n) => n.status === "done" && before.has(n.id) && before.get(n.id) !== "done").map((n) => n.id) : []));
    seen.current = new Map(graph.nodes.map((n) => [n.id, n.status]));
  }, [graph, source]);

  // The timing harness's marks, as the Plan column takes them: the film's first cards, and its first lit step.
  const liveCards = source === "live" && !!graph && graph.nodes.length > 0;
  const liveLit = source === "live" && !!graph && hasLitStep(graph);
  useEffect(() => {
    if (liveCards) nsMarkOnce("ns:live:first-card");
  }, [liveCards]);
  useEffect(() => {
    if (liveLit) nsMarkOnce("ns:live:first-lit");
  }, [liveLit]);

  let body: React.ReactNode;
  if (draft) body = null;
  else if (brain && !target && !brief) {
    const b = brainRead.load.state;
    body =
      b === "loading" ? (
        <p className="lv-muted" role="status" data-testid="live-loading">{c.briefLoading}</p>
      ) : b === "expired" ? (
        <p role="alert" data-testid="live-expired">
          {c.expired} <Link href={loginHref()}>{c.signIn}</Link>
        </p>
      ) : b === "notFound" ? (
        <p data-testid="live-notfound">{c.briefNotFound}</p>
      ) : b === "unavailable" ? (
        <p data-testid="live-unavailable">{c.briefUnavailable}</p>
      ) : (
        <div role="alert" data-testid="live-error">
          <p>{c.briefReadFailed}</p>
          <button type="button" className="cv-kbtn" onClick={brainRead.retry}>
            {c.retry}
          </button>
        </div>
      );
  } else if (!target) body = <p className="lv-muted" data-testid="live-notfound">{c.notFound}</p>;
  else if (!shown) body = <p className="lv-muted" data-testid="live-closed">{c.closed}</p>;
  else if (load.state === "loading") body = <p className="lv-muted" role="status" data-testid="live-loading">{c.loading}</p>;
  else if (load.state === "error")
    body = (
      <div role="alert" data-testid="live-error">
        <p>{c.readFailed}</p>
        <button type="button" className="cv-kbtn" onClick={retry}>
          {c.retry}
        </button>
      </div>
    );
  else if (load.state === "notFound") body = <p data-testid="live-notfound">{c.notFound}</p>;
  else if (load.state === "expired")
    body = (
      <p role="alert" data-testid="live-expired">
        {c.expired} <Link href={loginHref()}>{c.signIn}</Link>
      </p>
    );
  else if (load.state === "unavailable") body = <p data-testid="live-unavailable">{c.unavailable}</p>;
  else body = null;

  // A plan that cannot be shown here still leaves a way on (Pixel M11).
  const brainWaiting = !!brain && !target && !brief;
  const deadEnd =
    !graph &&
    (brainWaiting
      ? brainRead.load.state === "notFound" || brainRead.load.state === "unavailable"
      : !target || !shown || load.state === "notFound" || load.state === "unavailable");

  return (
    <div className="cv-root lv-root" data-studio-live="" data-testid="live-view">
      <header className="lv-head">
        <h1>{(draft && brief?.title) || (run ? c.runTitle : (load.state === "ready" && load.film?.film.view.film.title) || c.filmTitle)}</h1>
        <p className="lv-muted" data-testid={draft ? "live-draft-note" : undefined}>{draft ? c.draftNote : c.readOnly}</p>
        {run && target ? (
          <p className="lv-muted" data-testid="live-run-window">
            {target.kind === "window" ? c.runWindowSince : c.runWindow} {c.stagesLag}
          </p>
        ) : null}
        {graph && (graph.workflow !== undefined || graph.hold) ? <RunFacts graph={graph} /> : null}
        <p className="sr-only" role="status" aria-live="polite">
          {stale ? c.stale : graph?.settled ? c.settled : ""}
        </p>
        {stale ? <p className="lv-stale" data-testid="live-stale">{c.stale}</p> : null}
        {shown?.kind === "film" && load.state === "ready" && load.key === planKey && !load.graph.settled && !stale && (
          <p className="lv-muted" data-testid="live-refresh-mode">{realtime ? c.realtime : c.polling}</p>
        )}
        {graph?.runError ? (
          <p className="lv-fail" role="status" data-testid="live-run-error">
            {c.runFailed} {failureText(t, { id: "run", kind: "render", status: "failed", error: graph.runError, col: 0, row: 0 }, true).reason}
          </p>
        ) : null}
        {graph?.settled ? <p className="lv-muted" data-testid="live-settled">{c.settled}</p> : null}
      </header>
      {body}
      {recoveryFilm && recoveryViewer && recoverySegment ? (
        <FilmRecovery key={filmRecoveryKey(recoveryFilm, recoveryViewer, recoverySegment)} film={recoveryFilm} viewer={recoveryViewer}
          segment={recoverySegment} stale={stale} onQueued={retry} />
      ) : null}
      {deadEnd ? (
        <Link className="cv-kbtn self-start" href={studioPath("/studio")} data-testid="live-back">
          {c.backToStudio}
        </Link>
      ) : null}
      {target?.kind === "film" && shown && !draft ? <LiveLane initialSceneId={routedFilm ? handoffScene : null} load={load} planKey={planKey} stale={stale} selected={selected} onOpen={(id) => inspectNode(id, open)} retry={retry} editorScope={editorScope} recovery={recoveryOffer} /> : null}
      {graph ? (
        <div className={`lv-main${sel ? " has-details" : ""}${activity ? " has-activity" : ""}`}>
          {/* Only the visible cards above VISIBLE_ONLY: the lane's flight falls back to its own start for a card off screen. */}
          <StoryBoard graph={graph} selected={selected} onOpen={(id) => inspectNode(id, open)} lit={lit} visibleOnly />
          {sel ? <Details node={sel} nodes={graph.nodes} onSelect={(id) => inspectNode(id, setSelected)} run={run} filmId={target?.kind === "film" ? target.id : null} filmStatus={graph.filmStatus} recovery={recoveryOffer} video={graph.video} onClose={close} /> : null}
        </div>
      ) : null}
      {graph && activity ? (
        // Below the board, never beside it: a side column narrows the board until its ends fall outside at 1280-1440 (Pixel HIGH).
        <ActivityPanel activity={activity} run={run} lines={logs} plan={planKey} stale={stale} />
      ) : null}
    </div>
  );
}
