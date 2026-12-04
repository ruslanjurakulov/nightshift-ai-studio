"use client";

import { useRef, useState } from "react";
import { FileArchive } from "lucide-react";
import { Sheet, SheetContent, SheetDescription, SheetTitle, SheetTrigger } from "@/components/ui/Sheet";
import { useI18n } from "@/lib/i18n/context";
import { projectFileStrings } from "@/lib/i18n/editor-project-file";
import { docDuration } from "@/lib/editor";
import { changedTimelineFields, MAX_PROJECT_FILE_BYTES, parseProjectFile, type EditorProjectFile } from "@/lib/editorProjectFile";
import { readProjectFile, saveProject } from "./editorApi";

export function ProjectFileSheet({ id, title }: { id: string; title: string }) {
  const { t, fmt, locale } = useI18n();
  const c = projectFileStrings[locale];
  const [open, setOpen] = useState(false);
  const [review, setReview] = useState<{ file: EditorProjectFile; current: EditorProjectFile; changes: ReturnType<typeof changedTimelineFields> } | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const input = useRef<HTMLInputElement>(null);

  async function perform(action: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setMessage("");
    try { await action(); } catch { setMessage(c.failed); }
    finally { lock.current = false; setBusy(false); }
  }

  async function download() {
    const saved = await readProjectFile(id);
    if (!saved.ok) { setMessage(t.editor.errors[saved.error]); return; }
    const blob = new Blob([JSON.stringify(saved.value)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `Nightshift-${id}-r${saved.value.rev}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function inspect(file: File) {
    setReview(null);
    if (file.size > MAX_PROJECT_FILE_BYTES) { setMessage(t.editor.errors.doc_too_large); return; }
    let source: EditorProjectFile | null;
    try { source = parseProjectFile(JSON.parse(await file.text()), id); }
    catch { source = null; }
    if (!source) { setMessage(c.invalid); return; }
    const saved = await readProjectFile(id);
    if (!saved.ok) { setMessage(t.editor.errors[saved.error]); return; }
    const changes = changedTimelineFields(saved.value.doc, source.doc);
    if (!changes.length) { setMessage(c.identical); return; }
    setReview({ file: source, current: saved.value, changes });
  }

  async function restore() {
    if (!review) return;
    const result = await saveProject(id, review.current.rev, null, review.file.doc);
    if (!result.ok) {
      setMessage(t.editor.errors[result.error]);
      if (result.error === "stale_revision") setReview(null);
      return;
    }
    setReview(null);
    setMessage(fmt(c.saved, { rev: result.value.rev }));
  }

  const summary = (file: EditorProjectFile) => fmt(c.stats, {
    rev: file.rev, tracks: file.doc.tracks.length, seconds: Number(docDuration(file.doc).toFixed(2)),
    width: file.doc.width, height: file.doc.height, fps: file.doc.fps,
  });

  return <Sheet open={open} onOpenChange={next => {
    if (lock.current) return;
    setReview(null); setMessage(""); setOpen(next);
  }}>
    <SheetTrigger asChild>
      <button type="button" className="btn-quiet min-h-11 gap-2 px-3 text-sm" aria-label={fmt(c.forProject, { title })}>
        <FileArchive size={16} aria-hidden />{c.name}
      </button>
    </SheetTrigger>
    <SheetContent side="auto" closeLabel={t.studioCanvas.inspector.close}>
      <div className="grid min-w-0 gap-4 overflow-y-auto p-5">
        <SheetTitle className="mr-8 break-words text-lg font-semibold">{title}</SheetTitle>
        <SheetDescription>{c.note}</SheetDescription>
        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn-quiet min-h-11 px-3" disabled={busy} onClick={() => void perform(download)}>{c.download}</button>
          <button type="button" className="btn-quiet min-h-11 px-3" disabled={busy} onClick={() => input.current?.click()}>{c.select}</button>
          <input ref={input} hidden type="file" accept=".json,application/json" onChange={e => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) void perform(() => inspect(file));
          }} />
        </div>
        {review && <section className="grid gap-2" aria-label={c.compare}>
          <h3 className="font-semibold">{c.compare}</h3>
          <dl><dt>{c.current}</dt><dd>{summary(review.current)}</dd><dt>{c.fromFile}</dt><dd>{summary(review.file)}</dd></dl>
          <p>{fmt(c.changes, { fields: review.changes.map(field => c.fields[field]).join(", ") })}</p>
          <p>{c.confirmHint}</p>
          <button type="button" className="btn-primary min-h-11 justify-self-start px-4" disabled={busy}
            onClick={() => void perform(restore)}>{c.confirm}</button>
        </section>}
        <p role="status" aria-live="polite">{message}</p>
      </div>
    </SheetContent>
  </Sheet>;
}
