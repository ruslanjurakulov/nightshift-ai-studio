"use client";

import { useState } from "react";
import { Film, Music } from "lucide-react";
import { Timecode } from "@/components/ui/Timecode";
import type { EditorAsset } from "@/lib/editor";
import { useI18n } from "@/lib/i18n/context";

/** Search the assets already loaded for this project. Thumbnails use the library's
 * preview images, so browsing this list never downloads the video originals. */
export function EditorAssetList({ assets, untitled, onPick }: {
  assets: readonly EditorAsset[];
  untitled: string;
  onPick: (asset: EditorAsset) => void;
}) {
  const { t, locale } = useI18n();
  const [query, setQuery] = useState("");
  const needle = query.trim().toLocaleLowerCase(locale);
  const visible = needle ? assets.filter(a => (a.name || untitled).toLocaleLowerCase(locale).includes(needle)) : assets;
  return <>
    <input type="search" aria-label={t.media.search} placeholder={t.media.search}
      className="min-h-11 w-full min-w-0 rounded-[var(--ns-r-key)] border border-[var(--color-border)] bg-[var(--color-panel)] px-2 text-sm"
      value={query} onChange={e => setQuery(e.target.value)} />
    {visible.length === 0 && <p role="status" className="m-0 text-xs text-[var(--color-muted)]">{t.media.noMatches}</p>}
    <ul className="m-0 grid list-none grid-cols-1 gap-2 p-0 sm:grid-cols-2">
      {visible.map(asset => {
        const Icon = asset.kind === "audio" ? Music : Film;
        return <li key={asset.id} className="min-w-0">
          <button type="button" onClick={() => onPick(asset)}
            className="flex min-h-11 w-full items-center gap-2 rounded-[var(--ns-r-key)] border border-[var(--color-border)] px-2 py-1 text-left text-xs">
            {asset.thumbUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={asset.thumbUrl} alt="" loading="lazy" className="size-8 shrink-0 rounded object-cover" />
            ) : <Icon aria-hidden className="size-4 shrink-0 text-[var(--color-muted)]" />}
            <span className="flex min-w-0 flex-col">
              <span className="truncate text-[var(--color-fg)]">{asset.name || untitled}</span>
              <span className="text-[var(--color-muted)]"><Timecode value={asset.durationS} format="duration" /></span>
            </span>
          </button>
        </li>;
      })}
    </ul>
  </>;
}
