"use client";

import { ArrowLeft, AudioLines, Blend, Film, List, Palette, Scissors } from "lucide-react";
import { useI18n } from "@/lib/i18n/context";
import { fmt } from "@/lib/i18n";
import type { EditorAsset } from "@/lib/editor";

const sections = [
  { key: "all", Icon: List },
  { key: "edit", Icon: Scissors },
  { key: "picture", Icon: Palette },
  { key: "audio", Icon: AudioLines },
  { key: "transition", Icon: Blend },
] as const;

export type ClipInspectorSection = typeof sections[number]["key"];

export function focusEditorControl(from: HTMLElement, selector: string) {
  const target = from.closest("[data-editor-root]")?.querySelector<HTMLElement>(selector);
  if (!target) return;
  target.focus({ preventScroll: true });
  target.scrollIntoView?.({ block: "nearest", inline: "nearest" });
}

export function ClipInspectorNav({ asset, n, section, onSection }: {
  asset?: EditorAsset;
  n: number;
  section: ClipInspectorSection;
  onSection: (section: ClipInspectorSection) => void;
}) {
  const { t } = useI18n();
  const labels = t.editor.core.clipInspector;
  return (
    <div className="editor-clip-nav">
      <div className="editor-clip-source">
        {asset?.thumbUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={asset.thumbUrl} alt="" loading="lazy" />
        ) : <span className="editor-clip-icon"><Film aria-hidden size={18} /></span>}
        <div className="min-w-0">
          <h2 className="m-0 text-xs text-[var(--color-muted)]">{fmt(t.editor.clipHeading, { n })}</h2>
          <p className="m-0 truncate text-sm font-semibold" title={asset?.name ?? undefined}>{asset?.name || t.editor.untitledVideo}</p>
        </div>
        <button type="button" className="editor-clip-return" aria-label={labels.back} title={labels.back}
          onClick={(e) => focusEditorControl(e.currentTarget, "[data-editor-selected-clip]")}>
          <ArrowLeft aria-hidden size={17} />
        </button>
      </div>
      <div className="editor-clip-filters" role="group" aria-label={labels.tools}>
        {sections.map(({ key, Icon }) => (
          <button type="button" key={key} aria-pressed={section === key}
            data-editor-inspector-section={key} data-editor-inspector-current={section === key ? "" : undefined} onClick={() => onSection(key)}>
            <Icon aria-hidden size={15} />{labels[key]}
          </button>
        ))}
      </div>
    </div>
  );
}
