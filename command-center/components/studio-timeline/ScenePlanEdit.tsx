"use client";

import { useRef, useState } from "react";
import { PencilLine } from "lucide-react";
import { Sheet, SheetContent, SheetDescription, SheetTitle, SheetTrigger } from "@/components/ui/Sheet";
import { FilmErrorNotice } from "@/components/films/FilmErrorNotice";
import { cleanText, type FilmError, type FilmScene, type FilmView } from "@/lib/films";
import { useI18n } from "@/lib/i18n/context";
import { filmStudioStrings } from "@/lib/i18n/film-studio";

type SceneChanges = { narration?: string; visual_prompt?: string };
type Failure = { error: FilmError; detail?: string };

export function ScenePlanEdit({ view, scene, busy, stale, pause, reload, save }: {
  view: FilmView;
  scene?: FilmScene;
  busy: boolean;
  stale: boolean;
  pause: () => void;
  reload: () => void;
  save: (sceneId: string, version: number, changes: SceneChanges) => Promise<Failure | null>;
}) {
  const { t, fmt, locale } = useI18n();
  const c = t.studioTimeline.sceneEdit;
  const [base, setBase] = useState<{ scene: FilmScene; version: number; ordinal: number } | null>(null);
  const [words, setWords] = useState("");
  const [visual, setVisual] = useState("");
  const [review, setReview] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [lastEdit, setLastEdit] = useState<{ sceneId: string; before: SceneChanges; after: SceneChanges } | null>(null);
  const sending = useRef(false);
  const current = base ? view.scenes.find(s => s.id === base.scene.id) : undefined;
  const outdated = !!base && (view.film.version !== base.version || failure?.error === "film_changed");
  const changes: SceneChanges = {};
  if (base && words !== base.scene.narration && cleanText(words, true) !== base.scene.narration) changes.narration = cleanText(words, true);
  if (base && visual !== base.scene.visualPrompt && cleanText(visual, true) !== base.scene.visualPrompt) changes.visual_prompt = cleanText(visual, true);
  const restorable = lastEdit && base?.scene.id === lastEdit.sceneId && !outdated &&
    (lastEdit.after.narration === undefined || lastEdit.after.narration === base.scene.narration) &&
    (lastEdit.after.visual_prompt === undefined || lastEdit.after.visual_prompt === base.scene.visualPrompt);
  const tooLong = [...(changes.narration ?? "")].length > view.limits.max_narration_chars ||
    [...(changes.visual_prompt ?? "")].length > view.limits.max_prompt_chars;
  const canSave = view.editable && !busy && !stale && !outdated && !tooLong && Object.keys(changes).length > 0;

  function openChange(open: boolean) {
    if (sending.current) return;
    if (!open) { setBase(null); return; }
    if (!scene || !view.editable || busy || stale) return;
    pause();
    setBase({ scene, version: view.film.version, ordinal: view.scenes.indexOf(scene) + 1 });
    setWords(scene.narration);
    setVisual(scene.visualPrompt);
    setFailure(null);
    setReview(false);
  }

  function compareLatest() {
    if (!current || !base || base.version === view.film.version) { reload(); return; }
    // Preserve typed edits; adopt the other editor's values for fields this user did not change.
    if (changes.narration === undefined) setWords(current.narration);
    if (changes.visual_prompt === undefined) setVisual(current.visualPrompt);
    setBase({ scene: current, version: view.film.version, ordinal: view.scenes.indexOf(current) + 1 });
    setFailure(null);
    setReview(false);
  }

  async function confirm() {
    if (!base || !review || !canSave || sending.current) return;
    sending.current = true;
    try {
      const result = await save(base.scene.id, base.version, changes);
      setFailure(result);
      if (!result) {
        setLastEdit({
          sceneId: base.scene.id, after: changes,
          before: {
            ...(changes.narration !== undefined ? { narration: base.scene.narration } : {}),
            ...(changes.visual_prompt !== undefined ? { visual_prompt: base.scene.visualPrompt } : {}),
          },
        });
        setBase(null);
      }
      else if (result.error === "film_changed") reload();
    } catch {
      setFailure({ error: "failed" });
    } finally {
      sending.current = false;
    }
  }

  return <Sheet open={base !== null} onOpenChange={openChange}>
    {view.editable && scene && <SheetTrigger asChild>
      <button type="button" className="tl-live-scene" disabled={busy || stale} title={c.open}>
        <PencilLine aria-hidden size={16} />{c.open}
      </button>
    </SheetTrigger>}
    {base && <SheetContent side="auto" closeLabel={t.studioCanvas.inspector.close}>
      <div className="tl-plan-body">
        <SheetTitle>{review ? c.review : c.open}</SheetTitle>
        <SheetDescription>{fmt(c.scene, { n: base.ordinal })}{base.scene.title && ` · ${base.scene.title}`}</SheetDescription>
        {review ? <>
          {([
            [c.narration, base.scene.narration, changes.narration, c.captionImpact],
            [c.visual, base.scene.visualPrompt, changes.visual_prompt, c.visualImpact],
          ] as const).map(([label, before, after, impact]) => after === undefined ? null :
            <section key={label} className="tl-plan-diff">
              <h3>{label}</h3>
              <dl><dt>{c.before}</dt><dd>{before || c.empty}</dd><dt>{c.after}</dt><dd>{after || c.empty}</dd></dl>
              <p>{impact}</p>
            </section>)}
          <p>{c.price}</p>
        </> : <>
          <label>{c.narration}<textarea rows={3} value={words} onChange={e => setWords(e.target.value)} /></label>
          <label>{c.visual}<textarea rows={3} value={visual} onChange={e => setVisual(e.target.value)} /></label>
          {restorable && lastEdit && !Object.keys(changes).length && <button type="button" className="btn-quiet min-h-11 justify-self-start px-3"
            onClick={() => {
              setWords(lastEdit.before.narration ?? base.scene.narration);
              setVisual(lastEdit.before.visual_prompt ?? base.scene.visualPrompt);
              setReview(true);
            }}>{c.restore}</button>}
          {tooLong && <p role="alert">{fmt(c.limit, { n: view.limits.max_narration_chars, m: view.limits.max_prompt_chars })}</p>}
        </>}
        {outdated || stale ? <div role="alert">
          <p>{c.conflict}</p>
          {view.editable && current && <button type="button" className="btn-quiet min-h-11 px-3" onClick={stale ? reload : compareLatest}>{c.latest}</button>}
        </div> : failure && <FilmErrorNotice t={filmStudioStrings(locale)} error={failure.error} detail={failure.detail} />}
        <div className="flex flex-wrap justify-end gap-2">
          {review && <button type="button" className="btn-quiet min-h-11 px-3" disabled={busy} onClick={() => setReview(false)}>{c.back}</button>}
          <button type="button" className="btn-primary min-h-11 px-4" disabled={!canSave}
            onClick={review ? confirm : () => setReview(true)}>{review ? c.save : c.review}</button>
        </div>
      </div>
    </SheetContent>}
  </Sheet>;
}
