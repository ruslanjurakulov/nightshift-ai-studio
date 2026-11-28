"use client";

import { useEffect, useRef, useState } from "react";
import { Clapperboard } from "lucide-react";
import { channelPath } from "@/lib/channels";
import { loadDocument } from "@/lib/editor-nav";
import { parseFilmId } from "@/lib/films";
import { useI18n } from "@/lib/i18n/context";
import { FILM_EDITOR_WORKSPACE, filmEditorError, type FilmEditorError, type FilmEditorScope } from "@/lib/studio/filmEditor";

type Availability = "checking" | "ready" | FilmEditorError;

const noRetry = new Set<FilmEditorError>([
  "bad_request", "forbidden", "not_found", "editor_snapshot_missing", "editor_source_unavailable",
  "editor_cut_unsupported", "editor_project_deleted", "idempotency_conflict", "not_available",
]);

function requestKey(storageKey: string): string {
  try {
    const existing = parseFilmId(sessionStorage.getItem(storageKey));
    if (existing) return existing;
  } catch { /* the tab has no persistent storage */ }
  const key = crypto.randomUUID();
  try { sessionStorage.setItem(storageKey, key); } catch { /* the mounted control retains this key */ }
  return key;
}

/** A terminal cut can open an independent project while the finished download stays available. */
export function FilmEditorHandoff({ scope, filmId, masterId }: { scope: FilmEditorScope; filmId: string; masterId: string }) {
  const { orgId, userId, channel } = scope;
  const { t } = useI18n();
  const w = t.studioLive.editorHandoff;
  const endpoint = `/api/films/${encodeURIComponent(filmId)}/editor`;
  const [attempt, setAttempt] = useState(0);
  const [available, setAvailable] = useState<Availability>("checking");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<FilmEditorError | null>(null);
  const key = useRef<string | null>(null);
  const post = useRef<AbortController | null>(null);

  useEffect(() => {
    const read = new AbortController();
    const query = new URLSearchParams({ org_id: orgId, channel, master_id: masterId });
    async function check() {
      try {
        const reply = await fetch(`${endpoint}?${query}`, { cache: "no-store", signal: read.signal });
        const data = await reply.json().catch(() => null);
        if (!read.signal.aborted) setAvailable(reply.ok && data?.available === true ? "ready" : filmEditorError(data?.error));
      } catch {
        if (!read.signal.aborted) setAvailable("failed");
      }
    }
    void check();
    return () => {
      read.abort();
      post.current?.abort();
    };
  }, [attempt, orgId, channel, endpoint, masterId]);

  async function open() {
    if (post.current) return;
    const write = new AbortController();
    post.current = write;
    let leaving = false;
    setSubmitting(true);
    setError(null);
    try {
      key.current ??= requestKey(`ns.film-editor:${userId}:${orgId}:${filmId}:${masterId}`);
      const reply = await fetch(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ org_id: orgId, channel, master_id: masterId, request_id: key.current }),
        signal: write.signal,
      });
      const data = await reply.json().catch(() => null);
      if (write.signal.aborted) return;
      const id = parseFilmId(data?.project_id);
      if (!reply.ok || !id) {
        const error = filmEditorError(data?.error);
        if (noRetry.has(error)) setAvailable(error);
        setError(error);
        return;
      }
      loadDocument(channelPath(channel, `/editor/${id}#${FILM_EDITOR_WORKSPACE}`));
      leaving = true;
    } catch {
      if (!write.signal.aborted) setError("failed");
    } finally {
      if (!leaving) {
        post.current = null;
        if (!write.signal.aborted) setSubmitting(false);
      }
    }
  }

  if (available === "checking" || (!error && (available === "not_available" || available === "not_found" || available === "forbidden"))) return null;
  if (available !== "ready") return (
    <div className="ll-editor-handoff">
      <p className="ll-note" role={error ? "alert" : "status"}>{w.errors[available]}</p>
      {!noRetry.has(available) ? <button type="button" className="cv-kbtn" onClick={() => { setAvailable("checking"); setAttempt(attempt + 1); }}>
        {t.studioLive.retry}
      </button> : null}
    </div>
  );
  return (
    <div className="ll-editor-handoff">
      <button type="button" className="cv-kbtn" data-testid="film-open-editor" disabled={submitting} onClick={() => void open()}>
        <Clapperboard size={16} aria-hidden /> {submitting ? w.opening : w.open}
      </button>
      {error ? <p className="ll-note" role="alert">{w.errors[error]}</p> : null}
    </div>
  );
}
