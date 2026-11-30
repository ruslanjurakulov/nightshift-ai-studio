"use client";

import Link from "next/link";
import { useState } from "react";
import { LIBRARY_FILTERS, normalizeQuery, type LibraryFilter } from "@/components/media/libraryView";
import { AudioLines, Film, ImageIcon, Plus, Search, X } from "lucide-react";
import { useI18n } from "@/lib/i18n/context";
import { useChannelPath } from "@/lib/channels-client";
import type { PickerImage, PickerRecording, LibraryLoadState } from "@/components/studio/useLibraryImages";
import type { PortType } from "@/lib/studio/canvas";

/** The drag payload a library file carries onto the canvas: an id and a kind, nothing else. */
export const ASSET_MIME = "application/x-nightshift-asset";

export interface DroppedAsset {
  id: string;
  kind: PortType;
  name: string | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Read a drop, refusing anything that is not exactly the shape this drawer wrote (a drop can come from any page). */
export function readDrop(raw: string): DroppedAsset | null {
  try {
    const v = JSON.parse(raw) as Record<string, unknown>;
    if (typeof v.id !== "string" || !UUID.test(v.id)) return null;
    if (v.kind !== "image" && v.kind !== "video" && v.kind !== "audio") return null;
    return { id: v.id, kind: v.kind, name: typeof v.name === "string" ? v.name.slice(0, 120) : null };
  } catch {
    return null;
  }
}

/**
 * The organization's media library (migration 0038), read as the member through RLS by the shared hook, as a
 * drawer beside the canvas. A file drags onto the canvas (an asset node) or onto a node's input (wired at
 * once); "+" adds it without dragging, which is how the phone does it. Reading the library spends nothing.
 */
export function LibraryDrawer({
  state,
  images,
  recordings,
  onReload,
  onAdd,
  onClose,
  sheet = false,
}: {
  state: LibraryLoadState;
  images: readonly PickerImage[];
  recordings: readonly PickerRecording[];
  onReload: () => void;
  onAdd: (a: DroppedAsset) => void;
  onClose: () => void;
  sheet?: boolean;
}) {
  const { t, fmt } = useI18n();
  const c = t.studioCanvas.drawer;
  const path = useChannelPath();
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<LibraryFilter>("all");
  const query = normalizeQuery(search);
  const matches = (name: string | null) => !query || normalizeQuery(name || c.untitled).includes(query);
  const pictures = filter === "all" || filter === "image" ? images.filter((image) => matches(image.name)) : [];
  const clips = recordings.filter((recording) => (filter === "all" || filter === recording.kind) && matches(recording.name));
  const item = (a: DroppedAsset, thumb: string | null) => {
    const name = a.name || c.untitled;
    return (
      <li key={a.id} className="cv-asset">
        <div
          className="cv-asset-tile"
          draggable={!sheet}
          onDragStart={(e) => {
            e.dataTransfer.setData(ASSET_MIME, JSON.stringify(a));
            e.dataTransfer.effectAllowed = "copy";
          }}
          data-testid={`library-asset-${a.id}`}
        >
          {thumb ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={thumb} alt="" draggable={false} />
          ) : a.kind === "audio" ? (
            <AudioLines aria-hidden className="size-6" />
          ) : a.kind === "video" ? (
            <Film aria-hidden className="size-6" />
          ) : (
            <ImageIcon aria-hidden className="size-6" />
          )}
          <span className="cv-asset-name">{name}</span>
        </div>
        <button type="button" className="cv-asset-add" onClick={() => onAdd(a)} aria-label={fmt(c.add, { name })} title={fmt(c.add, { name })}>
          <Plus aria-hidden className="size-4" />
        </button>
      </li>
    );
  };
  return (
    <aside className={sheet ? "cv-drawer is-sheet" : "cv-drawer"} aria-label={c.title} data-testid="canvas-library">
      <header className="cv-inspector-head">
        <div className="min-w-0">
          <h2 className="cv-inspector-title">{c.title}</h2>
          <p className="cv-note">{c.hint}</p>
        </div>
        <button type="button" className="cv-icon-btn" onClick={onClose} aria-label={c.close} title={c.close}>
          <X aria-hidden className="size-4" />
        </button>
      </header>
      {state === "loading" ? (
        <p className="cv-note" role="status">
          {c.loading}
        </p>
      ) : state === "failed" ? (
        <div className="flex flex-col items-start gap-2">
          <p className="cv-note is-fail">{c.failed}</p>
          <button type="button" className="btn-quiet min-h-11 px-4 text-sm" onClick={onReload}>
            {c.retry}
          </button>
        </div>
      ) : state === "unavailable" ? (
        <p className="cv-note">{c.unavailable}</p>
      ) : images.length === 0 && recordings.length === 0 ? (
        <p className="cv-note" data-testid="library-empty">
          {c.empty}
        </p>
      ) : (
        <>
          <label className="cv-library-search">
            <span className="sr-only">{t.media.search}</span>
            <Search aria-hidden size={16} />
            <input type="search" className="cv-inp" placeholder={t.media.search} value={search} onChange={(event) => setSearch(event.target.value)} />
          </label>
          <div className="cv-library-filters" role="group" aria-label={t.media.filterLabel}>
            {LIBRARY_FILTERS.map((kind) => (
              <button type="button" key={kind} className="cv-kbtn" aria-pressed={filter === kind} onClick={() => setFilter(kind)}>
                {t.media.filters[kind]}
              </button>
            ))}
          </div>
          {pictures.length === 0 && clips.length === 0 && (
            <p className="cv-note" role="status">{t.media.noMatches}</p>
          )}
          {pictures.length > 0 && (
            <>
              <h3 className="cv-block-title">{c.pictures}</h3>
              <ul className="cv-assets">{pictures.map((i) => item({ id: i.id, kind: "image", name: i.name }, i.thumbUrl))}</ul>
            </>
          )}
          {clips.length > 0 && (
            <>
              <h3 className="cv-block-title">{filter === "all" ? c.recordings : t.media.filters[filter]}</h3>
              <ul className="cv-assets">{clips.map((r) => item({ id: r.id, kind: r.kind, name: r.name }, r.thumbUrl))}</ul>
            </>
          )}
        </>
      )}
      <Link href={path("/library")} className="cv-text-btn mt-auto">
        {c.openFull}
      </Link>
    </aside>
  );
}
